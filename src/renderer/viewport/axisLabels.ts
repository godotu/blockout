// Modified for cross-platform Windows support in 2026; see MODIFICATIONS.md.
/**
 * Ground compass labels (N/E/S/W) for the Blockout editor — editor chrome
 * only. The returned group must be added to SceneManager's `overlay`, so it
 * is hidden for every export pass and never reaches exported pixels.
 *
 * World convention: −Z = North, +X = East. Labels sit at ±10m on the ground —
 * close enough to stay inside the frustum for typical free-view framings:
 * N at (0, 0.02, −10), S at (0, 0.02, +10), E at (+10, 0.02, 0),
 * W at (−10, 0.02, 0) — the same 0.02 lift the grid uses to avoid z-fighting.
 * A small dial at the world origin (grey ring + gold north arrow + mini N
 * tag, y = 0.015) keeps north readable even in tight framings where the
 * outer plates fall outside the view.
 *
 * Each label is a CanvasTexture on a THREE.Sprite (always camera-facing),
 * with a dark text outline so it stays readable over the dark editor
 * background and bright day-lit grounds alike. `document` is only touched
 * inside `createCompassLabels`, and guarded, so importing this module in a
 * headless environment (node tests) is safe.
 */

import * as THREE from 'three'

interface CompassLabelSpec {
  text: 'N' | 'E' | 'S' | 'W'
  position: [number, number, number]
  color: string
}

const LABEL_SPECS: CompassLabelSpec[] = [
  // North is the reference direction — highlighted gold.
  { text: 'N', position: [0, 0.02, -10], color: '#e8c547' },
  { text: 'S', position: [0, 0.02, 10], color: '#9aa0aa' },
  { text: 'E', position: [10, 0.02, 0], color: '#9aa0aa' },
  { text: 'W', position: [-10, 0.02, 0], color: '#9aa0aa' }
]

const CANVAS_W = 256
const CANVAS_H = 128
/** On-ground plate size in meters (2:1, matching the canvas aspect). */
const PLATE_W = 2.4
const PLATE_H = 1.2
/** Above the grid (renderOrder 2) so labels never z-fight with grid lines. */
const LABEL_RENDER_ORDER = 2

/** Origin dial: flat ring band around the world origin. */
const RING_INNER = 1.05
const RING_OUTER = 1.2
/** Origin dial: north arrow length / half-width (apex points to −Z). */
const ARROW_LEN = 1.0
const ARROW_HALF_W = 0.1
/** Mini N tag inside the ring at north (2:1 like the plates). */
const MINI_N_SIZE = 0.5
/** Dial sits a hair under the plates' 0.02 lift; still above the grid. */
const DIAL_Y = 0.015

function makeLabelTexture(text: string, color: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = CANVAS_W
  canvas.height = CANVAS_H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2D canvas context unavailable for compass labels')
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H)
  ctx.font = 'bold 108px system-ui, -apple-system, "Segoe UI", sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  // Dark outline first, colored fill on top — readable on light and dark.
  ctx.strokeStyle = 'rgba(10, 11, 13, 0.9)'
  ctx.lineWidth = 16
  ctx.strokeText(text, CANVAS_W / 2, CANVAS_H / 2 + 4)
  ctx.fillStyle = color
  ctx.fillText(text, CANVAS_W / 2, CANVAS_H / 2 + 4)
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}

function makeLabelSprite(text: string, color: string, w: number, h: number): THREE.Sprite {
  const material = new THREE.SpriteMaterial({
    map: makeLabelTexture(text, color),
    transparent: true,
    depthWrite: false,
    sizeAttenuation: true
  })
  const sprite = new THREE.Sprite(material)
  sprite.scale.set(w, h, 1)
  sprite.renderOrder = LABEL_RENDER_ORDER
  return sprite
}

/**
 * Build the four ground compass labels plus the origin dial as a THREE.Group
 * for the editor overlay. Safe to call only where `document` exists (the live
 * editor); in headless environments it returns an empty group instead of
 * throwing.
 */
export function createCompassLabels(): THREE.Group {
  const group = new THREE.Group()
  group.name = '__compassLabels'
  if (typeof document === 'undefined') return group
  for (const spec of LABEL_SPECS) {
    const sprite = makeLabelSprite(spec.text, spec.color, PLATE_W, PLATE_H)
    sprite.position.set(spec.position[0], spec.position[1], spec.position[2])
    group.add(sprite)
  }

  // Origin ground compass — grey ring + gold north arrow + mini N tag, so
  // orientation reads even in framings where the ±10m plates are off-screen.
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(RING_INNER, RING_OUTER, 48),
    new THREE.MeshBasicMaterial({
      color: '#6f7681',
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      side: THREE.DoubleSide
    })
  )
  ring.rotation.x = -Math.PI / 2
  ring.position.y = DIAL_Y
  ring.renderOrder = LABEL_RENDER_ORDER
  group.add(ring)

  // Triangle in the shape XY plane with apex at +Y; rotated flat so +Y lands
  // on world −Z (north) and the tail sits at the ring center.
  const arrowShape = new THREE.Shape()
  arrowShape.moveTo(0, ARROW_LEN)
  arrowShape.lineTo(ARROW_HALF_W, 0)
  arrowShape.lineTo(-ARROW_HALF_W, 0)
  arrowShape.closePath()
  const arrow = new THREE.Mesh(
    new THREE.ShapeGeometry(arrowShape),
    new THREE.MeshBasicMaterial({ color: '#e8c547', depthWrite: false, side: THREE.DoubleSide })
  )
  arrow.rotation.x = -Math.PI / 2
  arrow.position.y = DIAL_Y
  arrow.renderOrder = LABEL_RENDER_ORDER
  group.add(arrow)

  const miniN = makeLabelSprite('N', '#e8c547', MINI_N_SIZE, MINI_N_SIZE / 2)
  miniN.position.set(0, DIAL_Y, -0.72)
  miniN.renderOrder = LABEL_RENDER_ORDER + 1
  group.add(miniN)

  return group
}
