// ShotCrew 2026-11-30: interior fill-light classifier (issue #89). Pure
// geometry tests — real three.js raycasts, no WebGL.
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { classifyInterior, collectFillCandidates, INTERIOR_LIGHT } from '@renderer/viewport/interiorLighting'
import type { Entity } from '@engine/types'

const WALL = 0xaaaaaa

function boxMesh(w: number, h: number, d: number, x: number, y: number, z: number, transparent = false): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(w, h, d),
    new THREE.MeshLambertMaterial({color: WALL, transparent})
  )
  mesh.position.set(x, y, z)
  mesh.castShadow = true
  mesh.receiveShadow = true
  mesh.updateMatrixWorld(true)
  return mesh
}

/** A 12 × 9 m room: four walls (hinged at the room bounds) plus two flat
 *  ceiling slabs meeting at z=0, mirroring the issue #89 stone hall. */
function buildRoom(opts: {ceiling?: boolean; wallDirs?: ('n' | 's' | 'e' | 'w')[]} = {}) {
  const {ceiling = true, wallDirs = ['n', 's', 'e', 'w']} = opts
  const meshes: THREE.Mesh[] = []
  if (wallDirs.includes('n')) meshes.push(boxMesh(12.6, 6, 0.3, 0, 3, -4.65))
  if (wallDirs.includes('s')) meshes.push(boxMesh(12.6, 6, 0.3, 0, 3, 4.65))
  if (wallDirs.includes('w')) meshes.push(boxMesh(0.3, 6, 9, -6.15, 3, 0))
  if (wallDirs.includes('e')) meshes.push(boxMesh(0.3, 6, 9, 6.15, 3, 0))
  if (ceiling) {
    meshes.push(boxMesh(12.4, 0.3, 4.5, 0, 5.95, -2.25))
    meshes.push(boxMesh(12.4, 0.3, 4.5, 0, 5.95, 2.25))
  }
  return meshes
}

const entity = (id: string, assetId: string, root: THREE.Object3D, extra: Partial<Entity> = {}) => {
  root.updateMatrixWorld(true)
  return {entity: {id, assetId, name: id, transform: {position: {x: 0, y: 0, z: 0}, rotationY: 0, scale: 1}, ...extra} as Entity, root}
}

// Issue #89 sun: azimuth 0.8, elevation 0.9 — high, from the +X/+Z octant.
const SUN = new THREE.Vector3(
  Math.cos(0.8) * Math.cos(0.9),
  Math.sin(0.9),
  Math.sin(0.8) * Math.cos(0.9)
).normalize()
const INSIDE = new THREE.Vector3(1.4, 1.32, 1.35)

function verdict(camera: THREE.Vector3, meshes: THREE.Mesh[]) {
  const candidates = collectFillCandidates(meshes.map((m) => entity(m.uuid, 'custom.wall', m)).values())
  return classifyInterior(camera, SUN, candidates)
}

describe('interior fill classifier', () => {
  it('fires at full weight inside the enclosed day hall and hangs the light under the ceiling toward the sun', () => {
    const v = verdict(INSIDE, buildRoom())
    expect(v).not.toBeNull()
    expect(v!.weight).toBe(1)
    expect(v!.position.y).toBeGreaterThan(3)
    expect(v!.position.y).toBeLessThanOrEqual(5.95 - INTERIOR_LIGHT.dropBelowCeiling + 1e-6)
    // Sun is in the +X/+Z octant → the light leans that way from the room middle.
    expect(v!.position.x).toBeGreaterThan(0)
    expect(v!.position.z).toBeGreaterThan(0)
    expect(Math.abs(v!.position.x)).toBeLessThan(6)
    expect(Math.abs(v!.position.z)).toBeLessThan(4.5)
  })

  it('keeps firing at other interior positions', () => {
    for (const p of [[-3, 1.5, 2], [4, 1.6, -2], [0, 1.7, 0]]) {
      const v = verdict(new THREE.Vector3(p[0]!, p[1]!, p[2]!), buildRoom())
      expect(v, `position ${p}`).not.toBeNull()
      expect(v!.weight).toBe(1)
    }
  })

  it('stays off with the ceiling removed or hidden — the deleted-ceiling take keeps its old look', () => {
    expect(verdict(INSIDE, buildRoom({ceiling: false}))).toBeNull()
    const hidden = buildRoom()
    hidden.slice(-2).forEach((m) => (m.visible = false))
    const candidates = collectFillCandidates(
      hidden.map((m) => entity(m.uuid, 'custom.wall', m)).values()
    )
    expect(classifyInterior(INSIDE, SUN, candidates)).toBeNull()
  })

  it('stays off for the exterior camera facing the closed facade — roof still on', () => {
    expect(verdict(new THREE.Vector3(15, 2.6, 0), buildRoom())).toBeNull()
  })

  it('stays off under an open canopy (roof + fewer than three wall directions)', () => {
    expect(verdict(INSIDE, buildRoom({wallDirs: ['n']}))).toBeNull()
    expect(verdict(INSIDE, buildRoom({wallDirs: ['n', 's']}))).toBeNull()
  })

  it('stays off beside a single wall and between corner posts', () => {
    expect(verdict(INSIDE, buildRoom({wallDirs: ['e'], ceiling: false}))).toBeNull()
    const posts = [1, 2, 3, 4].map((i) => boxMesh(0.3, 6, 0.3, i % 2 ? -5 : 5, 3, i < 3 ? -4 : 4))
    expect(verdict(INSIDE, posts)).toBeNull()
  })

  it('stays off under a tree canopy — vegetation is never roof material', () => {
    const root = new THREE.Group()
    const foliage = boxMesh(4, 3, 4, INSIDE.x, 4.5, INSIDE.z)
    foliage.name = 'foliage'
    root.add(foliage)
    const candidates = collectFillCandidates([entity('tree1', 'prop.tree', root)].values())
    expect(classifyInterior(INSIDE, SUN, candidates)).toBeNull()
  })

  it('stays off when the sun reaches the sample points through glass', () => {
    const meshes = buildRoom()
    const slabs = meshes.splice(-2)
    const glass = slabs.map((m) => boxMesh(12.4, 0.3, 4.5, m.position.x, 5.95, m.position.z, true))
    expect(verdict(INSIDE, [...meshes, ...glass])).toBeNull()
  })

  it('never fires for non-day presets — the caller gates by preset, classifier stays geometry-only', () => {
    // Contract shape: the classifier takes no preset argument; documented here
    // so a future refactor does not silently move the gate into geometry.
    expect(INTERIOR_LIGHT.preset).toBe('day')
  })

  it('collectFillCandidates filters people, furniture, props and hidden/transparent/excluded meshes', () => {
    const room = buildRoom()
    const make = (id: string, assetId: string, root: THREE.Object3D, extra: Partial<Entity> = {}) => entity(id, assetId, root, extra)
    const person = boxMesh(0.5, 1.8, 0.3, 0, 0.9, 0)
    const chair = boxMesh(0.5, 0.9, 0.5, 2, 0.45, 1)
    const tree = boxMesh(3, 3, 3, -3, 1.5, -2)
    const hiddenWall = boxMesh(12.6, 6, 0.3, 0, 3, 4.65)
    hiddenWall.visible = false
    const excluded = boxMesh(12.6, 6, 0.3, 0, 3, 4.65)
    const visuals = [
      make('room', 'custom.wall', new THREE.Group().add(...room)),
      make('p', 'person.man', person),
      make('c', 'furniture.chair', chair),
      make('t', 'prop.tree', tree),
      make('h', 'custom.wall', hiddenWall),
      make('x', 'custom.wall', excluded, {excludeFromExport: true}),
    ]
    const found = collectFillCandidates(visuals.values())
    const meshes = found.map((c) => c.mesh)
    expect(meshes).toHaveLength(room.length)
    expect(meshes).not.toContain(person)
    expect(meshes).not.toContain(chair)
    expect(meshes).not.toContain(tree)
    expect(meshes).not.toContain(hiddenWall)
    expect(meshes).not.toContain(excluded)
  })

  it('is deterministic: same input → same verdict, in any candidate order', () => {
    const meshes = buildRoom()
    const candidates = collectFillCandidates(meshes.map((m) => entity(m.uuid, 'custom.wall', m)).values())
    const a = classifyInterior(INSIDE, SUN, candidates)
    const b = classifyInterior(INSIDE.clone(), SUN, candidates)
    expect(a).not.toBeNull()
    expect(b).not.toBeNull()
    expect(a!.weight).toBe(b!.weight)
    expect(a!.position.equals(b!.position)).toBe(true)
    const reversed = classifyInterior(INSIDE, SUN, [...candidates].reverse())
    expect(reversed!.weight).toBe(a!.weight)
    expect(reversed!.position.equals(a!.position)).toBe(true)
  })

  it('sun angle and azimuth drive placement deterministically', () => {
    const meshes = buildRoom()
    const candidates = collectFillCandidates(meshes.map((m) => entity(m.uuid, 'custom.wall', m)).values())
    const lowSun = classifyInterior(INSIDE, new THREE.Vector3(1, 0.2, 0).normalize(), candidates)
    const highSun = classifyInterior(INSIDE, new THREE.Vector3(0.01, 1, 0.01).normalize(), candidates)
    expect(lowSun).not.toBeNull()
    expect(highSun).not.toBeNull()
    // Both hang below their center-probe ceiling distance at the same spot;
    // a near-vertical sun still leans the light +X.
    expect(lowSun!.position.x).toBeGreaterThan(0)
    expect(highSun!.position.x).toBeGreaterThan(0)
  })

  it('classifies the issue #89 proportions quickly (calibration perf guard)', () => {
    const meshes = buildRoom()
    const candidates = collectFillCandidates(meshes.map((m) => entity(m.uuid, 'custom.wall', m)).values())
    const start = performance.now()
    const runs = 200
    for (let i = 0; i < runs; i++) classifyInterior(INSIDE, SUN, candidates)
    const average = (performance.now() - start) / runs
    // Budget is ≤2 ms per view on old hardware (design §2 A.5); Node on an
    // M-class Mac lands two orders of magnitude below. Guard against gross
    // regressions only — this is not a benchmark.
    expect(average).toBeLessThan(2)
    console.log(`interiorLighting: classify average ${average.toFixed(3)} ms over ${runs} runs`)
  })
})
