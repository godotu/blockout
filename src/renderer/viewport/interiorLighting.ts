// ShotCrew 2026-11-30: automatic interior fill light for enclosed day views
// (issue #89 — a closed ceiling removes the sun's directional light and the
// hemisphere fallback flattens everything to one gray). See MODIFICATIONS.md.
/**
 * Detects "the camera is under a real roof, walled in, and the sun cannot
 * reach it" from the scene's own geometry — no scene tags, no UI, no new
 * fields — and derives the fill light's deterministic position.
 *
 * Detection is a pure function of (camera XZ, candidate meshes, sun
 * direction): fixed probe rays, fixed thresholds, no randomness, no wall
 * clock, no frame-to-frame hysteresis. Same input → same light, in any
 * draw order, in the viewport and in every clean export frame.
 */
import * as THREE from 'three'
import { assetSpec } from '@engine/assets'
import type { Entity } from '@engine/types'

/**
 * Calibration constants (design 2026-11-30 §2 route A). Starting values came
 * from the design; the light strength/range were then calibrated against the
 * frozen issue #89 shots 02/05 and synthetic open-air negatives, and FROZEN
 * here (2026-11-30). Values carry units — meters, candelas, radians.
 */
export const INTERIOR_LIGHT = {
  /** Only the day preset gets the fill light; other presets keep their intent. */
  preset: 'day',
  /** Sample ring radius around the camera in world X/Z (m). */
  sampleRadius: 0.75,
  /** Eye/shoulder height for the horizontal enclosure rays (m). */
  eyeHeight: 1.5,
  /** An up-ray counts as ceiling cover within this distance band (m). */
  ceilingNear: 0.2,
  ceilingFar: 20,
  /** Horizontal surfaces must span at least this on BOTH world axes to be
   *  roof material, not a beam or a post (m). */
  ceilingSpan: 1.2,
  /** Enclosure probe reach (m) and minimum face extents for wall material (m). */
  wallReach: 20,
  wallFaceMin: 1.5,
  /** Sun-block probe reach (m). */
  sunReach: 40,
  /** Smooth-transition bands around the gate ratios; the upper edges ARE the
   *  design gates (≥4/5 overhead with the center mandatory, ≥3/4 walls,
   *  ≥4/5 sun-blocked → weight exactly 1; design §2 A.2). The enclosure lower
   *  edge sits at 0.6 so open canopies (roof + ≤2 wall directions) and tree
   *  shade stay exactly zero while door thresholds still fade smoothly. */
  fadeOverhead: [0.6, 0.8] as const,
  fadeEnclosure: [0.6, 0.75] as const,
  fadeSunBlock: [0.6, 0.8] as const,
  /** Neutral point light with inverse-square falloff. Intensity in candela,
   *  calibrated on frozen shots 02/05 (see MODIFICATIONS.md). */
  color: 0xffffff,
  intensity: 120,
  distance: 16,
  decay: 2,
  /** Light hangs this far below the detected ceiling (m). */
  dropBelowCeiling: 0.75,
  /** Horizontal offset toward the sun side, × estimated room short side. */
  offsetShortSide: 0.25,
  /** Fallback room short side when only one wall direction is hit (m). */
  fallbackShortSide: 6
} as const

/** Entity categories that can never form architecture. */
const NON_ARCHITECTURE = new Set(['people', 'animals', 'vehicles', 'furniture', 'props'])

export interface FillCandidate {
  mesh: THREE.Mesh
  /** World AABB, precomputed once per query. */
  box: THREE.Box3
  /** box horizontal spans (x, z) and vertical span (y). */
  spanX: number
  spanZ: number
  spanY: number
}

/** Collect the meshes eligible to be roof/wall material: visible, shadowed,
 *  opaque, and belonging to an entity category that builds architecture.
 *  Custom imports are NOT filtered by name — geometry size rules below
 *  decide whether a mesh can be a ceiling or an enclosure face. */
export function collectFillCandidates(
  visuals: Iterable<{ entity: Entity; root: THREE.Object3D }>
): FillCandidate[] {
  const candidates: FillCandidate[] = []
  const box = new THREE.Box3()
  const size = new THREE.Vector3()
  for (const { entity, root } of visuals) {
    if (entity.excludeFromExport) continue
    if (NON_ARCHITECTURE.has(assetSpec(entity.assetId).category)) continue
    root.traverseVisible((node) => {
      if (!(node instanceof THREE.Mesh)) return
      const material = Array.isArray(node.material) ? node.material[0] : node.material
      if (!material || material.transparent || material instanceof THREE.ShadowMaterial) return
      box.setFromObject(node)
      if (box.isEmpty()) return
      box.getSize(size)
      candidates.push({
        mesh: node,
        box: box.clone(),
        spanX: size.x,
        spanZ: size.z,
        spanY: size.y
      })
    })
  }
  return candidates
}

const smoothstep = (x: number, edge0: number, edge1: number) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

export interface InteriorVerdict {
  /** 0..1 — 1 fully enclosed, fades to exactly 0 across doorways/open air. */
  weight: number
  /** Deterministic fill-light world position. */
  position: THREE.Vector3
}

const UP = new THREE.Vector3(0, 1, 0)
/** Face is roof-like when its world normal points at least somewhat downward. */
const DOWN_FACING = 0.3
/** Face is wall-like when it is not strongly horizontal. */
const WALL_TILT = 0.6

/**
 * Classify the camera against the candidate meshes and derive the light
 * placement. `sunDir` must point TOWARD the sun (normalized). Returns null
 * whenever the center overhead probe misses — open air, awnings, tree shade
 * and exterior cameras all fail that first probe and cost four raycasts.
 */
export function classifyInterior(
  cameraPosition: THREE.Vector3,
  sunDir: THREE.Vector3,
  candidates: FillCandidate[]
): InteriorVerdict | null {
  const raycaster = new THREE.Raycaster()
  const origin = new THREE.Vector3()
  const normalMatrix = new THREE.Matrix3()
  const normal = new THREE.Vector3()

  // Broad phase per probe target: roof spans, wall faces, anything solid.
  const roofs: FillCandidate[] = []
  const walls: FillCandidate[] = []
  const solid: THREE.Mesh[] = []
  for (const c of candidates) {
    solid.push(c.mesh)
    if (Math.min(c.spanX, c.spanZ) >= INTERIOR_LIGHT.ceilingSpan) roofs.push(c)
    if (Math.max(c.spanX, c.spanZ) >= INTERIOR_LIGHT.wallFaceMin && c.spanY >= INTERIOR_LIGHT.wallFaceMin) walls.push(c)
  }
  if (!solid.length) return null
  const roofMeshes = roofs.map((c) => c.mesh)
  const wallMeshes = new Set<THREE.Object3D>(walls.map((c) => c.mesh))

  const firstRoofHit = (x: number, y: number, z: number) => {
    raycaster.set(origin.set(x, y, z), UP)
    raycaster.far = INTERIOR_LIGHT.ceilingFar
    raycaster.near = INTERIOR_LIGHT.ceilingNear
    for (const hit of raycaster.intersectObjects(roofMeshes, false)) {
      if (hit.distance < INTERIOR_LIGHT.ceilingNear || hit.distance > INTERIOR_LIGHT.ceilingFar) continue
      if (!hit.face) continue
      normal.copy(hit.face.normal).applyMatrix3(normalMatrix.getNormalMatrix(hit.object.matrixWorld))
      if (normal.dot(UP) >= -DOWN_FACING) continue
      return hit
    }
    return null
  }

  // 1. Overhead cover: center + 4-point ring at the camera's X/Z.
  const r = INTERIOR_LIGHT.sampleRadius
  const ring: [number, number][] = [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]]
  const centerHit = firstRoofHit(cameraPosition.x, cameraPosition.y, cameraPosition.z)
  if (!centerHit) return null
  let roofCount = 1
  for (const [dx, dz] of ring.slice(1)) {
    if (firstRoofHit(cameraPosition.x + dx, cameraPosition.y, cameraPosition.z + dz)) roofCount++
  }

  // 2. Enclosure: four horizontal rays at eye height. The FIRST obstacle
  // decides — a small prop (chair, post) means the direction is open; a
  // wall-material vertical face means the direction is enclosed.
  const eye = INTERIOR_LIGHT.eyeHeight
  const dirs = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1)]
  const wallHits: {dir: THREE.Vector3; point: THREE.Vector3}[] = []
  raycaster.near = INTERIOR_LIGHT.ceilingNear
  raycaster.far = INTERIOR_LIGHT.wallReach
  for (const dir of dirs) {
    raycaster.set(origin.set(cameraPosition.x, eye, cameraPosition.z), dir)
    const hit = raycaster.intersectObjects(solid, false)[0]
    if (!hit || !hit.face || !wallMeshes.has(hit.object)) continue
    normal.copy(hit.face.normal).applyMatrix3(normalMatrix.getNormalMatrix(hit.object.matrixWorld))
    if (Math.abs(normal.y) >= WALL_TILT) continue
    wallHits.push({dir, point: hit.point.clone()})
  }

  // 3. Direct sun blocked by the building at every sample point.
  raycaster.far = INTERIOR_LIGHT.sunReach
  let blocked = 0
  for (const [dx, dz] of ring) {
    raycaster.set(origin.set(cameraPosition.x + dx, eye, cameraPosition.z + dz), sunDir)
    if (raycaster.intersectObjects(solid, false).length > 0) blocked++
  }

  // Gate ratios with deterministic door-transition fades. The upper fade
  // edges ARE the design gates: 4/5 overhead, 3/4 enclosure, 4/5 sun-blocked
  // → weight exactly 1; anything less fades smoothly toward 0.
  const [oh0, oh1] = INTERIOR_LIGHT.fadeOverhead
  const [en0, en1] = INTERIOR_LIGHT.fadeEnclosure
  const [sb0, sb1] = INTERIOR_LIGHT.fadeSunBlock
  const weight =
    smoothstep(roofCount / 5, oh0, oh1) *
    smoothstep(wallHits.length / 4, en0, en1) *
    smoothstep(blocked / 5, sb0, sb1)
  if (weight <= 0) return null

  // Placement: the room's middle comes from OPPOSING wall pairs (midpoint of
  // each axis's two hits), not the centroid of all hits — a corner camera
  // would otherwise drag the light into its own corner. Single-sided axes
  // fall back to their hit; the ceiling distance at the center probe sets the
  // hanging height; the light leans toward the fixed sun side by a quarter of
  // the room's short side so people and walls get a brightness difference.
  const axisCenter = (axis: 'x' | 'z') => {
    const positive = wallHits.find((h) => h.dir[axis] > 0)
    const negative = wallHits.find((h) => h.dir[axis] < 0)
    if (positive && negative) return (positive.point[axis] + negative.point[axis]) / 2
    if (positive) return positive.point[axis] - INTERIOR_LIGHT.fallbackShortSide / 2
    if (negative) return negative.point[axis] + INTERIOR_LIGHT.fallbackShortSide / 2
    return cameraPosition[axis]
  }
  const cx = axisCenter('x')
  const cz = axisCenter('z')
  let spanX: number | null = null, spanZ: number | null = null
  for (const a of wallHits) for (const b of wallHits) {
    if (a.dir.x !== 0 && b.dir.x !== 0 && a.dir.x !== b.dir.x) spanX = Math.abs(a.point.x - b.point.x)
    if (a.dir.z !== 0 && b.dir.z !== 0 && a.dir.z !== b.dir.z) spanZ = Math.abs(a.point.z - b.point.z)
  }
  const shortSide = Math.min(spanX ?? INTERIOR_LIGHT.fallbackShortSide, spanZ ?? INTERIOR_LIGHT.fallbackShortSide)
  const sunSide = new THREE.Vector3(sunDir.x, 0, sunDir.z)
  if (sunSide.lengthSq() < 1e-6) sunSide.set(1, 0, 0)
  sunSide.normalize().multiplyScalar(shortSide * INTERIOR_LIGHT.offsetShortSide)
  const ceilingY = cameraPosition.y + centerHit.distance
  const position = new THREE.Vector3(cx + sunSide.x, ceilingY - INTERIOR_LIGHT.dropBelowCeiling, cz + sunSide.z)
  return {weight, position}
}
