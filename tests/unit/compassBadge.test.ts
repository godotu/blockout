// Issue J — compass corner badge on exported still PNGs.
// northNeedleVector screen-coord convention (x right, y down; screen-up =
// camera facing): needle = (−sin bearing, −cos bearing), so North plots
// straight up for bearing 0 and to the left for bearing 90 (camera facing
// East). badgeReadout mirrors formatHeading (359.6 → `N 0°` carry, pitch
// positive = up, level at 0). drawCompassBadge is exercised against a
// recording context stub: every primitive it emits must stay inside the
// canvas (the backing-plate arcs are the outermost geometry, so their
// bounding box IS the plate rect).
import { describe, expect, it } from 'vitest'
import {
  badgeReadout,
  drawCompassBadge,
  northNeedleVector
} from '../../src/renderer/export/compassBadge'

const RAD = Math.PI / 180

/** Recording stub for CanvasRenderingContext2D (only what the badge uses). */
class MockCtx {
  arcs: { cx: number; cy: number; r: number }[] = []
  points: { x: number; y: number }[] = []
  texts: { text: string; x: number; y: number }[] = []
  fills: string[] = []
  strokes: string[] = []
  saveCount = 0
  restoreCount = 0
  fillStyle = '#000'
  strokeStyle = '#000'
  lineWidth = 1
  lineCap: CanvasLineCap = 'butt'
  font = '10px sans-serif'
  textAlign: CanvasTextAlign = 'start'
  textBaseline: CanvasTextBaseline = 'alphabetic'

  measureText(text: string): TextMetrics {
    const m = /([\d.]+)px/.exec(this.font)
    const size = m ? parseFloat(m[1] ?? '10') : 10
    return { width: size * 0.62 * text.length } as TextMetrics
  }
  save(): void {
    this.saveCount++
  }
  restore(): void {
    this.restoreCount++
  }
  beginPath(): void {}
  closePath(): void {}
  moveTo(x: number, y: number): void {
    this.points.push({ x, y })
  }
  lineTo(x: number, y: number): void {
    this.points.push({ x, y })
  }
  arc(cx: number, cy: number, r: number): void {
    this.arcs.push({ cx, cy, r })
  }
  fill(): void {
    this.fills.push(this.fillStyle)
  }
  stroke(): void {
    this.strokes.push(this.strokeStyle)
  }
  fillText(text: string, x: number, y: number): void {
    this.texts.push({ text, x, y })
  }
}

const asCtx = (m: MockCtx): CanvasRenderingContext2D => m as unknown as CanvasRenderingContext2D

/** Bounding box of every recorded arc extent (center ± radius). */
function arcsBBox(m: MockCtx): { minX: number; minY: number; maxX: number; maxY: number } {
  const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const a of m.arcs) {
    bbox.minX = Math.min(bbox.minX, a.cx - a.r)
    bbox.minY = Math.min(bbox.minY, a.cy - a.r)
    bbox.maxX = Math.max(bbox.maxX, a.cx + a.r)
    bbox.maxY = Math.max(bbox.maxY, a.cy + a.r)
  }
  return bbox
}

/** Everything the badge drew (arcs, strokes, text anchors) inside the canvas. */
function expectInBounds(m: MockCtx, width: number, height: number): void {
  for (const a of m.arcs) {
    expect(a.cx - a.r).toBeGreaterThanOrEqual(0)
    expect(a.cy - a.r).toBeGreaterThanOrEqual(0)
    expect(a.cx + a.r).toBeLessThanOrEqual(width)
    expect(a.cy + a.r).toBeLessThanOrEqual(height)
  }
  for (const p of m.points) {
    expect(p.x).toBeGreaterThanOrEqual(0)
    expect(p.x).toBeLessThanOrEqual(width)
    expect(p.y).toBeGreaterThanOrEqual(0)
    expect(p.y).toBeLessThanOrEqual(height)
  }
  for (const t of m.texts) {
    expect(t.x).toBeGreaterThanOrEqual(0)
    expect(t.x).toBeLessThanOrEqual(width)
    expect(t.y).toBeGreaterThanOrEqual(0)
    expect(t.y).toBeLessThanOrEqual(height)
  }
}

describe('northNeedleVector', () => {
  it('maps the cardinal bearings to screen directions (up/left/down/right)', () => {
    expect(northNeedleVector(0)).toEqual({ x: 0, y: -1 }) // facing North → N is up
    expect(northNeedleVector(90).x).toBeCloseTo(-1, 12) // facing East → N is left
    expect(northNeedleVector(90).y).toBeCloseTo(0, 12)
    expect(northNeedleVector(180).x).toBeCloseTo(0, 12) // facing South → N is down
    expect(northNeedleVector(180).y).toBeCloseTo(1, 12)
    expect(northNeedleVector(270).x).toBeCloseTo(1, 12) // facing West → N is right
    expect(northNeedleVector(270).y).toBeCloseTo(0, 12)
  })

  it('stays a unit vector and wraps every 360°', () => {
    for (let b = 0; b < 360; b += 15) {
      const v = northNeedleVector(b)
      expect(Math.hypot(v.x, v.y)).toBeCloseTo(1, 12)
      expect(v.x).toBeCloseTo(northNeedleVector(b + 360).x, 12)
      expect(v.y).toBeCloseTo(northNeedleVector(b + 360).y, 12)
      expect(v.x).toBeCloseTo(northNeedleVector(b - 360).x, 12)
      expect(v.y).toBeCloseTo(northNeedleVector(b - 360).y, 12)
    }
  })

  it('matches the −bearing rotation of screen-up for arbitrary angles', () => {
    // Screen-up (0,−1) rotated counterclockwise-by-bearing in y-down coords
    // (i.e. north sits −bearing clockwise from the camera facing).
    for (const b of [7, 33.5, 96, 142.2, 188, 233.7, 301, 344.9]) {
      const v = northNeedleVector(b)
      expect(v.x).toBeCloseTo(-Math.sin(b * RAD), 12)
      expect(v.y).toBeCloseTo(-Math.cos(b * RAD), 12)
    }
  })
})

describe('badgeReadout', () => {
  it('carries 359.6° up into N 0° (same rule as formatHeading)', () => {
    expect(badgeReadout(359.6, 8)).toEqual({ bearing: 'N 0°', pitch: '8° up' })
  })

  it('labels 45°-sector bearings with degrees', () => {
    expect(badgeReadout(225, -8).bearing).toBe('SW 225°')
    expect(badgeReadout(0, 0).bearing).toBe('N 0°')
    expect(badgeReadout(45.4, 0).bearing).toBe('NE 45°')
    expect(badgeReadout(-90, 0).bearing).toBe('W 270°')
  })

  it('formats pitch as up/down/level (positive = up)', () => {
    expect(badgeReadout(0, 8).pitch).toBe('8° up')
    expect(badgeReadout(0, -8).pitch).toBe('8° down')
    expect(badgeReadout(0, 0.2).pitch).toBe('level')
    expect(badgeReadout(0, -0.2).pitch).toBe('level')
  })
})

describe('drawCompassBadge', () => {
  it('fits inside a 1280×720 landscape frame with the spec margin', () => {
    const m = new MockCtx()
    drawCompassBadge(asCtx(m), 1280, 720, { bearingDeg: 0, pitchDeg: 0.2 })
    expectInBounds(m, 1280, 720)
    // The plate arcs are the outermost geometry: their bbox IS the plate.
    const bbox = arcsBBox(m)
    const pad = Math.round(Math.min(1280, 720) * 0.03)
    expect(1280 - bbox.maxX).toBeCloseTo(pad, 3)
    expect(720 - bbox.maxY).toBeCloseTo(pad, 3)
    expect(bbox.minX).toBeGreaterThan(0)
    expect(bbox.minY).toBeGreaterThan(0)
    expect(m.saveCount).toBe(m.restoreCount)
  })

  it('fits inside a 720×1280 portrait frame with the spec margin', () => {
    const m = new MockCtx()
    drawCompassBadge(asCtx(m), 720, 1280, { bearingDeg: 225, pitchDeg: -8 })
    expectInBounds(m, 720, 1280)
    const bbox = arcsBBox(m)
    const pad = Math.round(Math.min(720, 1280) * 0.03)
    expect(720 - bbox.maxX).toBeCloseTo(pad, 3)
    expect(1280 - bbox.maxY).toBeCloseTo(pad, 3)
    expect(bbox.minX).toBeGreaterThan(0)
    expect(bbox.minY).toBeGreaterThan(0)
    expect(m.saveCount).toBe(m.restoreCount)
  })

  it('draws the gold needle, white south half, dark plate and the N label', () => {
    const m = new MockCtx()
    drawCompassBadge(asCtx(m), 1280, 720, { bearingDeg: 225, pitchDeg: -8 })
    expect(m.strokes).toContain('#e8c547') // gold north half
    expect(m.strokes).toContain('rgba(255,255,255,0.75)') // white south half
    expect(m.strokes).toContain('rgba(255,255,255,0.55)') // dial rim
    expect(m.fills).toContain('rgba(0,0,0,0.38)') // backing plate
    const texts = m.texts.map((t) => t.text)
    expect(texts).toContain('N')
    expect(texts).toContain('SW 225°')
    expect(texts).toContain('8° down')
  })

  it('renders the level readout text', () => {
    const m = new MockCtx()
    drawCompassBadge(asCtx(m), 1280, 720, { bearingDeg: 0, pitchDeg: 0.2 })
    const texts = m.texts.map((t) => t.text)
    expect(texts).toContain('N 0°')
    expect(texts).toContain('level')
  })
})
