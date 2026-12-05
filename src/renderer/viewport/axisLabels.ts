// Modified for cross-platform Windows support in 2026; see MODIFICATIONS.md.
/**
 * Ground compass labels (N/E/S/W) for the Blockout editor — editor chrome
 * only. The returned group must be added to SceneManager's `overlay`, so it
 * is hidden for every export pass and never reaches exported pixels.
 *
 * World convention: −Z = North, +X = East. Labels sit just inside the 60m
 * grid edge: N at (0, 0.02, −24), S at (0, 0.02, +24), E at (+24, 0.02, 0),
 * W at (−24, 0.02, 0) — the same 0.02 lift the grid uses to avoid z-fighting.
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
  { text: 'N', position: [0, 0.02, -24], color: '#e8c547' },
  { text: 'S', position: [0, 0.02, 24], color: '#9aa0aa' },
  { text: 'E', position: [24, 0.02, 0], color: '#9aa0aa' },
  { text: 'W', position: [-24, 0.02, 0], color: '#9aa0aa' }
]

const CANVAS_W = 256
const CANVAS_H = 128
/** On-ground plate size in meters (2:1, matching the canvas aspect). */
const PLATE_W = 1.6
const PLATE_H = 0.8
/** Above the grid (renderOrder 2) so labels never z-fight with grid lines. */
const LABEL_RENDER_ORDER = 2

function makeLabelTexture(text: string, color: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = CANVAS_W
  canvas.height = CANVAS_H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2D canvas context unavailable for compass labels')
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H)
  ctx.font = 'bold 88px system-ui, -apple-system, "Segoe UI", sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  // Dark outline first, colored fill on top — readable on light and dark.
  ctx.strokeStyle = 'rgba(10, 11, 13, 0.9)'
  ctx.lineWidth = 14
  ctx.strokeText(text, CANVAS_W / 2, CANVAS_H / 2 + 4)
  ctx.fillStyle = color
  ctx.fillText(text, CANVAS_W / 2, CANVAS_H / 2 + 4)
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}

/**
 * Build the four ground compass labels as a THREE.Group for the editor
 * overlay. Safe to call only where `document` exists (the live editor); in
 * headless environments it returns an empty group instead of throwing.
 */
export function createCompassLabels(): THREE.Group {
  const group = new THREE.Group()
  group.name = '__compassLabels'
  if (typeof document === 'undefined') return group
  for (const spec of LABEL_SPECS) {
    const material = new THREE.SpriteMaterial({
      map: makeLabelTexture(spec.text, spec.color),
      transparent: true,
      depthWrite: false,
      sizeAttenuation: true
    })
    const sprite = new THREE.Sprite(material)
    sprite.position.set(spec.position[0], spec.position[1], spec.position[2])
    sprite.scale.set(PLATE_W, PLATE_H, 1)
    sprite.renderOrder = LABEL_RENDER_ORDER
    group.add(sprite)
  }
  return group
}
