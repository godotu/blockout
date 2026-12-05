/**
 * Compass corner badge for exported still PNGs (bottom-right overlay).
 *
 * The exported reference frame should still carry the camera heading once it
 * leaves the editor, so the viewer can tell which way the camera faces.
 * The badge is a small compass dial + a two-line heading readout, drawn on
 * top of the rendered frame — nothing else about the frame changes.
 *
 * Pure 2D-canvas math and drawing: no three.js and no DOM beyond the
 * CanvasRenderingContext2D argument, so the helpers unit-test in node with a
 * recording context stub.
 *
 * World convention (matches src/shared/compass.ts): -Z = North, +X = East;
 * bearing = panToBearing(pan), 0 = North, 90 = East, clockwise; pitch
 * positive = looking up. The badge stays screen-upright — camera roll is
 * intentionally NOT applied (same call as the editor HUD, which also shows
 * heading without roll).
 */

import { bearingLabel, normalizeDeg } from '../../shared/compass'

/**
 * Screen-space unit vector (x right, y down) pointing at "North" on the
 * badge dial. Screen-up equals the camera's facing direction, so North sits
 * at a clockwise offset of −bearing from screen-up:
 *   bearing=0 → (0,−1) straight up, bearing=90 → (−1,0) to the left.
 */
export function northNeedleVector(bearingDeg: number): { x: number; y: number } {
  const rad = (normalizeDeg(bearingDeg) * Math.PI) / 180
  // `|| 0` normalizes −0 (e.g. −sin(0)) to +0 — same number, tidier value.
  return { x: -Math.sin(rad) || 0, y: -Math.cos(rad) || 0 }
}

/**
 * Two-line readout for the badge: `SW 225°` + `8° down` / `8° up` / `level`.
 * Bearing rounds to whole degrees with the 359.6 → 0 carry (same rule as
 * formatHeading); pitch uses whole degrees, positive = up, 0 (after
 * rounding) = level.
 */
export function badgeReadout(bearingDeg: number, pitchDeg: number): { bearing: string; pitch: string } {
  const bearing = normalizeDeg(bearingDeg)
  const rounded = Math.round(bearing) % 360
  const pitch = Math.round(pitchDeg)
  const pitchText = pitch === 0 ? 'level' : `${Math.abs(pitch)}° ${pitch > 0 ? 'up' : 'down'}`
  return { bearing: `${bearingLabel(bearing)} ${rounded}°`, pitch: pitchText }
}

function badgeFont(size: number): string {
  return `600 ${size}px system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif`
}

/** Rounded-rect path built from arc quarter-corners (no ctx.roundRect). */
function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arc(x + w - r, y + r, r, -Math.PI / 2, 0)
  ctx.arc(x + w - r, y + h - r, r, 0, Math.PI / 2)
  ctx.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI)
  ctx.arc(x + r, y + r, r, Math.PI, (Math.PI * 3) / 2)
  ctx.closePath()
}

/**
 * Draw the compass badge into the bottom-right corner of a 2D canvas that
 * already holds the rendered frame. Restores the context state before
 * returning; draws no branding/watermark text — just the dial and readout,
 * deliberately restrained so it does not fight the reference frame.
 *
 * Roll is ignored: the dial and text stay screen-upright regardless of
 * camera roll (editor HUD parity, see file comment).
 */
export function drawCompassBadge(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  opts: { bearingDeg: number; pitchDeg: number }
): void {
  const minDim = Math.min(width, height)
  const pad = Math.round(minDim * 0.03) // margin from the canvas edges
  const d = Math.round(minDim * 0.12) // dial diameter
  const r = d / 2
  const platePad = d * 0.22 // backing-plate padding around dial + text
  const rimW = Math.max(1, d * 0.03)

  const readout = badgeReadout(opts.bearingDeg, opts.pitchDeg)
  const bearingSize = d * 0.26
  const pitchSize = d * 0.18

  ctx.save()

  // Measure the readout first so the backing plate is sized to fit.
  const textGap = d * 0.26
  ctx.font = badgeFont(bearingSize)
  const bearingW = ctx.measureText(readout.bearing).width
  ctx.font = badgeFont(pitchSize)
  const pitchW = ctx.measureText(readout.pitch).width
  const textW = Math.max(bearingW, pitchW)

  const plateW = d + textGap + textW + platePad * 2
  const plateH = d + platePad * 2
  const plateX = width - pad - plateW
  const plateY = height - pad - plateH

  // Semi-transparent dark rounded plate under dial + text.
  ctx.fillStyle = 'rgba(0,0,0,0.38)'
  roundedRectPath(ctx, plateX, plateY, plateW, plateH, d * 0.18)
  ctx.fill()

  const cx = plateX + platePad + r
  const cy = plateY + platePad + r

  // Dial rim. The rim and its cardinal ticks stay in fixed screen
  // positions — only the needle rotates with the bearing.
  ctx.strokeStyle = 'rgba(255,255,255,0.55)'
  ctx.lineWidth = rimW
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.stroke()

  ctx.beginPath()
  for (const a of [0, 90, 180, 270]) {
    const rad = (a * Math.PI) / 180
    const dx = Math.sin(rad)
    const dy = -Math.cos(rad)
    const outer = r - rimW
    const inner = outer - d * 0.09
    ctx.moveTo(cx + dx * outer, cy + dy * outer)
    ctx.lineTo(cx + dx * inner, cy + dy * inner)
  }
  ctx.stroke()

  // Needle from the hub to the rim: gold north half, white south half.
  const n = northNeedleVector(opts.bearingDeg)
  ctx.lineCap = 'round'
  ctx.lineWidth = Math.max(1, d * 0.05)
  ctx.strokeStyle = '#e8c547'
  ctx.beginPath()
  ctx.moveTo(cx, cy)
  ctx.lineTo(cx + n.x * r, cy + n.y * r)
  ctx.stroke()
  ctx.strokeStyle = 'rgba(255,255,255,0.75)'
  ctx.beginPath()
  ctx.moveTo(cx, cy)
  ctx.lineTo(cx - n.x * r, cy - n.y * r)
  ctx.stroke()

  // Hub dot on the needle axis.
  ctx.fillStyle = 'rgba(255,255,255,0.9)'
  ctx.beginPath()
  ctx.arc(cx, cy, d * 0.05, 0, Math.PI * 2)
  ctx.fill()

  // Small gold N beside the needle's north tip (screen coords — no roll).
  ctx.fillStyle = '#e8c547'
  ctx.font = badgeFont(d * 0.2)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('N', cx + n.x * (r + d * 0.14), cy + n.y * (r + d * 0.14))

  // Two-line readout right of the dial, vertically centered on it.
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  const gap = d * 0.04
  const blockH = bearingSize * 1.1 + gap + pitchSize * 1.1
  const y0 = cy - blockH / 2
  const tx = cx + r + textGap
  ctx.fillStyle = '#ffffff'
  ctx.font = badgeFont(bearingSize)
  ctx.fillText(readout.bearing, tx, y0 + bearingSize * 0.88)
  ctx.fillStyle = 'rgba(255,255,255,0.8)'
  ctx.font = badgeFont(pitchSize)
  ctx.fillText(readout.pitch, tx, y0 + bearingSize * 1.1 + gap + pitchSize * 0.88)

  ctx.restore()
}
