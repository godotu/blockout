/**
 * Compass math for the Blockout editor chrome — HUD heading readout, the
 * Inspector heading field, and the ground N/E/S/W labels. Pure functions:
 * no DOM and no three.js dependencies, so they run in node unit tests.
 *
 * World convention (matches the editor grid and engine/path.ts `headingOf`):
 *   -Z = North, +X = East, +Y = up.
 *
 * Camera-mark angles are radians. `pan` is the three.js Y-yaw,
 * pan = atan2(-dir.x, -dir.z) with dir = target − position; the compass
 * bearing (0=N, 90=E, clockwise) is normalize(−deg(pan)).
 * `tilt` is the X-pitch of shotCam.rotation (Euler order YXZ): POSITIVE
 * looks UP (the engine stores tilt = asin(viewDir.y), see e.g.
 * SceneManager.dropCameraMarkAtView and engine/camera-moves.ts `aim`),
 * negative looks down.
 */

const DEG_PER_RAD = 180 / Math.PI

/** Normalize degrees into [0, 360). */
export function normalizeDeg(deg: number): number {
  return ((deg % 360) + 360) % 360
}

/**
 * Camera pan (radians) → compass bearing in degrees, [0, 360).
 * 0 = North (−Z), 90 = East (+X), clockwise. Heading = −Pan.
 */
export function panToBearing(panRad: number): number {
  return normalizeDeg(-panRad * DEG_PER_RAD)
}

/**
 * Inverse of {@link panToBearing}: compass bearing in degrees → camera pan
 * in radians, normalized to (−π, π] — the atan2 range the marks and gizmo
 * commits already store, so the value stays compatible with the existing
 * Pan field and rig sampling.
 */
export function bearingToPan(bearingDeg: number): number {
  const raw = -bearingDeg / DEG_PER_RAD
  // atan2(sin, cos) re-wraps any angle into (−π, π].
  return Math.atan2(Math.sin(raw), Math.cos(raw))
}

/** 45° compass sectors centered on the eight cardinal points (337.5–22.5 = N). */
const SECTORS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const

export type BearingLabel = (typeof SECTORS)[number]

/** Compass sector label for a bearing in degrees (any range; normalized). */
export function bearingLabel(bearingDeg: number): BearingLabel {
  const idx = Math.round(normalizeDeg(bearingDeg) / 45) % 8
  return SECTORS[idx]!
}

/**
 * Camera tilt (radians) → signed pitch in degrees.
 * Positive = UP (engine convention: tilt = asin(viewDir.y)), negative = down.
 */
export function pitchDegFromTilt(tiltRad: number): number {
  return tiltRad * DEG_PER_RAD
}

/**
 * One-line compass readout for a camera mark, e.g.
 * `NW 326° · pitch 8° down · 35mm` (a camera aimed 8° below the horizon).
 * Bearing rounds to whole degrees with 359.6 → 0 carry; pitch uses whole
 * degrees, "up" when positive, "down" when negative, "level" when it
 * rounds to 0.
 */
export function formatHeading(panRad: number, tiltRad: number, focalLength: number): string {
  const bearing = panToBearing(panRad)
  const label = bearingLabel(bearing)
  const pitch = Math.round(pitchDegFromTilt(tiltRad))
  const pitchText = pitch === 0 ? 'level' : `${Math.abs(pitch)}° ${pitch > 0 ? 'up' : 'down'}`
  return `${label} ${Math.round(bearing) % 360}° · pitch ${pitchText} · ${Math.round(focalLength)}mm`
}
