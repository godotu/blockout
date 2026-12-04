/**
 * Soft clay tint for static (non-humanoid) custom GLBs — extracted from
 * SceneManager so the pure material logic stays unit-testable without the
 * React/store/WebGL module graph.
 *
 * Color source: `params.color` wins over the legacy `label.color` fallback.
 * Only #rrggbb values count; invalid/empty colors leave the model untouched.
 *
 * Shape discipline: preserve the material's original form. A GLTF mesh is
 * usually ONE material on a geometry with NO `geometry.groups`, and three.js
 * `WebGLRenderer.renderObject` draws ARRAY materials group-by-group — so
 * writing `mesh.material = [singleMaterial]` on a groupless geometry issues
 * zero draw calls and the whole mesh disappears (render job still succeeds).
 */
import * as THREE from 'three'

const STATIC_TINT_HEX = /^#[0-9a-f]{6}$/i

export interface StaticTintSources {
  /** entity.params.color — primary tint channel. */
  paramsColor?: unknown
  /** entity.label.color — legacy fallback, still honored. */
  labelColor?: unknown
}

function firstValidHex(...candidates: unknown[]): string {
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (STATIC_TINT_HEX.test(trimmed)) return trimmed
  }
  return ''
}

export function applyStaticClayTint(scene: THREE.Object3D, sources: StaticTintSources): void {
  const hex = firstValidHex(sources.paramsColor, sources.labelColor)
  if (!hex) return
  const src = new THREE.Color()
  try {
    src.set(hex)
  } catch {
    return
  }
  const hsl = { h: 0, s: 0, l: 0 }
  src.getHSL(hsl, THREE.SRGBColorSpace)
  const clay = new THREE.Color().setHSL(
    hsl.h,
    Math.min(hsl.s, 0.28),
    Math.min(0.6, Math.max(0.38, hsl.l)),
    THREE.SRGBColorSpace
  )
  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (!(mesh.isMesh ?? false)) return
    const source = mesh.material
    const tintOne = (m: THREE.Material): THREE.Material => {
      const cm = (m as THREE.MeshLambertMaterial).clone()
      if (cm.color) cm.color.lerp(clay, 0.5)
      return cm
    }
    // Keep the original shape: single -> single, array -> array of same
    // length (matches geometry.groups semantics).
    mesh.material = Array.isArray(source) ? source.map(tintOne) : tintOne(source as THREE.Material)
  })
}
