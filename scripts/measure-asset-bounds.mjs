// Measure the browser renderer's default builtins in entity-local meters.
// Run from the repo with Node 22: node scripts/measure-asset-bounds.mjs
// Compare a saved catalog: node scripts/measure-asset-bounds.mjs --check FILE
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Box3, Vector3 } from 'three'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const [mode, file, extra] = process.argv.slice(2)
assert(mode === undefined || (mode === '--check' && file && !extra), 'Use --check FILE or no arguments')

function measure(group, id) {
  const bounds = new Box3()
  const vertex = new Vector3()
  // The builder group sits under the renderer's entity root, which has an
  // identity transform by default. Keep the builder's own transforms.
  group.updateMatrixWorld(true)
  group.traverseVisible((mesh) => {
    // Only builder meshes enter here. Viewport bounds, lines, labels and
    // selection overlays live outside this tree or are non-mesh objects.
    if (!mesh.isMesh) return
    assert(!mesh.isInstancedMesh && !mesh.isBatchedMesh, `Unsupported instanced geometry in ${id}`)
    const { geometry, material } = mesh
    const index = geometry.getIndex()
    const positions = geometry.getAttribute('position')
    assert(positions, `Missing mesh positions in ${id}`)
    const range = geometry.drawRange
    const drawEnd = Math.min(range.start + range.count, index?.count ?? positions.count)
    const groups = Array.isArray(material)
      ? geometry.groups.filter(({materialIndex}) => material[materialIndex]?.visible)
      : material.visible ? [{start: 0, count: drawEnd}] : []
    for (const {start, count} of groups) {
      const end = Math.min(start + count, drawEnd)
      for (let i = Math.max(start, range.start); i < end; i++) {
        // Mesh.getVertexPosition applies morph targets, and SkinnedMesh
        // applies bone deformation using the updated world matrices.
        mesh.getVertexPosition(index ? index.getX(i) : i, vertex).applyMatrix4(mesh.matrixWorld)
        assert(Number.isFinite(vertex.x) && Number.isFinite(vertex.y) && Number.isFinite(vertex.z),
          `Non-finite mesh vertex in ${id}`)
        bounds.expandByPoint(vertex)
      }
    }
  })
  assert(!bounds.isEmpty(), `No measurable mesh for ${id}`)
  return bounds
}

const coords = ({x, y, z}) => ({x, y, z})
const cacheDir = await mkdtemp(join(tmpdir(), 'blockout-asset-bounds-'))
let vite
try {
  vite = await createServer({
    root,
    configFile: false,
    cacheDir,
    resolve: { alias: { '@engine': join(root, 'src/engine') } },
    server: { middlewareMode: true, ws: false, watch: null }
  })
  const [{ ASSET_CATALOG }, { buildAsset }] = await Promise.all([
    vite.ssrLoadModule('/src/engine/assets.ts'),
    vite.ssrLoadModule('/src/renderer/viewport/builders.ts')
  ])
  const entries = new Map()
  for (const {id} of ASSET_CATALOG) {
    assert(!entries.has(id), `Duplicate builtin ${id}`)
    const {group, animate} = buildAsset(id)
    animate?.({ gait: 'stand', phase: 0, speed: 0, distance: 0, time: 0 })
    const bounds = measure(group, id)
    entries.set(id, {min: coords(bounds.min), max: coords(bounds.max)})
  }

  const wall = entries.get('prim.wall')
  assert(wall, 'Missing prim.wall')
  for (const [axis, size] of Object.entries({ x: 3, y: 2.7, z: 0.15 })) {
    assert(Math.abs(wall.max[axis] - wall.min[axis] - size) < 1e-6, `Unexpected prim.wall ${axis} extent`)
  }
  const json = JSON.stringify(Object.fromEntries(entries), null, 2) + '\n'
  if (mode === '--check') {
    assert.equal(await readFile(file, 'utf8'), json, `Measured bounds differ from ${file}`)
    console.error(`Verified measured bounds for ${entries.size} builtins`)
  } else {
    process.stdout.write(json)
  }
} finally {
  await vite?.close()
  await rm(cacheDir, { recursive: true, force: true })
}
