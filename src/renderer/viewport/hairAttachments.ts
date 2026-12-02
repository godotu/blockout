/**
 * Hair attachment builder for the universal humanoid rig driver.
 *
 * Builds clean, sculptural low-poly hair groups for imported skinned GLB
 * humanoids. Origin of every group is the HEAD CENTER (the driver attaches
 * it to the head bone); all geometry auto-fits `headRadius` so the styles
 * stay clearly distinguishable in far/mid shots and backlit silhouettes:
 *   - bun       — high chignon at the back of the skull
 *   - ponytail  — tail cascading down the back
 *   - long      — shoulder-length fall wrapping the skull
 *   - bob       — chin/jaw-length bob with side curtains
 *   - messy     — spiky tousled teen crop
 *   - parted    — side-parted crop with a visible part ridge
 *   - buzz      — skin-tight crew cut shell
 *   - bald      — horseshoe ring above the ears (classic male pattern)
 *   - short     — regular short crop
 *
 * Materials are the same restrained clay palette as the rig driver body:
 * dark charcoal or silver grey, no hue.
 */

import * as THREE from 'three'

export const RIG_HAIR_STYLES = [
  'keep',
  'auto',
  'short',
  'buzz',
  'parted',
  'messy',
  'bun',
  'bob',
  'long',
  'bald',
  'grey',
  'ponytail'
] as const

/** Charcoal (default) and silver hair clays — strictly neutral, no hue. */
const HAIR_DARK = 0x2b2927
const HAIR_SILVER = 0xb8b8bc

const mat = (color: number): THREE.MeshLambertMaterial =>
  new THREE.MeshLambertMaterial({ color, flatShading: true })

function sphere(r: number, m: THREE.Material, seg = 14): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, seg, Math.max(8, seg >> 1)), m)
  mesh.castShadow = true
  return mesh
}

function shell(r: number, m: THREE.Material, thetaLen: number, seg = 16): THREE.Mesh {
  // Open-bottom skull cap: phiLength full, theta clamps how far down the cap reaches.
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, seg, 12, 0, Math.PI * 2, 0, thetaLen), m)
  mesh.castShadow = true
  return mesh
}

/**
 * Build a hair attachment group. `isSilver` (or the `'grey'` style) forces
 * the silver clay. Returns null for `'keep'` (model keeps its own hair) or
 * unknown styles. Head faces -Z (project convention).
 */
export function buildHairAttachment(
  style: string,
  headRadius: number,
  isSilver?: boolean
): THREE.Group | null {
  const silver = isSilver === true || style === 'grey'
  const color = silver ? HAIR_SILVER : HAIR_DARK
  const m = mat(color)
  const r = Math.max(0.03, headRadius)
  const group = new THREE.Group()
  group.name = 'rigHair'
  group.userData.rigHair = style

  switch (style) {
    case 'keep':
      return null
    case 'auto':
    case 'short': {
      // Regular crop: snug cap + subtle side coverage.
      group.add(shell(r * 1.12, m, 2.05))
      break
    }
    case 'buzz': {
      // Skin-tight crew cut: barely larger than the skull, short reach.
      group.add(shell(r * 1.05, m, 1.85))
      break
    }
    case 'parted': {
      // Crop cap plus a raised part ridge running front-to-back.
      group.add(shell(r * 1.12, m, 2.05))
      const ridge = new THREE.Mesh(new THREE.BoxGeometry(r * 0.14, r * 0.3, r * 1.5), m)
      ridge.position.set(r * 0.32, r * 0.92, -r * 0.05)
      ridge.rotation.z = -0.25
      ridge.castShadow = true
      group.add(ridge)
      break
    }
    case 'messy': {
      // Tousled teen crop: base cap + off-center tufts.
      group.add(shell(r * 1.14, m, 2.0))
      const tuft = [
        [r * 0.45, r * 0.85, -r * 0.35, r * 0.42],
        [-r * 0.4, r * 0.9, -r * 0.1, r * 0.36],
        [r * 0.05, r * 0.95, r * 0.3, r * 0.34],
        [-r * 0.25, r * 0.8, -r * 0.55, r * 0.3]
      ] as const
      for (const [x, y, z, s] of tuft) {
        const ball = sphere(s, m, 8)
        ball.position.set(x, y, z)
        group.add(ball)
      }
      break
    }
    case 'bun': {
      // Sleek cap pulled back + chignon at the upper back of the skull.
      group.add(shell(r * 1.1, m, 2.0))
      const bun = sphere(r * 0.48, m, 12)
      bun.position.set(0, r * 0.25, r * 0.92)
      group.add(bun)
      break
    }
    case 'ponytail': {
      // Cap + gathering band + tail cascading down the back.
      group.add(shell(r * 1.1, m, 2.0))
      const band = new THREE.Mesh(new THREE.TorusGeometry(r * 0.28, r * 0.1, 6, 10), m)
      band.position.set(0, r * 0.15, r * 0.95)
      band.rotation.x = Math.PI / 2
      band.castShadow = true
      group.add(band)
      const tail = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.34, r * 0.14, r * 2.6, 8), m)
      tail.position.set(0, -r * 1.0, r * 0.95)
      tail.rotation.x = 0.18
      tail.castShadow = true
      group.add(tail)
      break
    }
    case 'bob': {
      // Jaw-length bob: deep cap + side curtains framing the face.
      group.add(shell(r * 1.18, m, 2.35))
      for (const side of [-1, 1]) {
        const curtain = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.3, r * 0.38, r * 1.15, 8), m)
        curtain.position.set(side * r * 0.95, -r * 0.55, -r * 0.05)
        curtain.castShadow = true
        group.add(curtain)
      }
      break
    }
    case 'long': {
      // Shoulder-length fall: deep cap + back panel draping below the skull.
      group.add(shell(r * 1.2, m, 2.55))
      const back = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.02, r * 0.7, r * 1.9, 10, 1, true), m)
      back.position.set(0, -r * 0.95, r * 0.28)
      back.rotation.x = 0.14
      back.castShadow = true
      group.add(back)
      break
    }
    case 'bald': {
      // Male-pattern baldness: horseshoe ring wrapping above the ears,
      // open across the crown and the forehead.
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(r * 1.02, r * 0.2, 7, 18, Math.PI * 1.25),
        m
      )
      ring.position.y = r * 0.05
      ring.rotation.x = Math.PI / 2
      ring.rotation.z = Math.PI * 0.375 // gap faces forward (-Z)
      ring.castShadow = true
      group.add(ring)
      break
    }
    case 'grey': {
      // Grey is a tint target over a regular crop.
      group.add(shell(r * 1.12, m, 2.05))
      break
    }
    default:
      return null
  }
  return group
}
