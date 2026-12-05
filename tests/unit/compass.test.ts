// Issue 3e284e95 — compass/heading math for the Blockout editor chrome.
// World convention: -Z = North, +X = East. Camera pan is the three.js yaw
// atan2(-dir.x, -dir.z), so bearing = normalize(-deg(pan)); tilt is the
// X-pitch, positive = looking UP (engine convention, tilt = asin(viewDir.y)).
import { describe, expect, it } from 'vitest'
import {
  bearingLabel,
  bearingToPan,
  formatHeading,
  normalizeDeg,
  panToBearing,
  pitchDegFromTilt
} from '../../src/shared/compass'

const RAD = Math.PI / 180

/** Angular distance between two angles, modulo 2π (handles the ±π seam). */
function angDiff(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))
}

describe('panToBearing', () => {
  it('maps the cardinal pans to compass bearings', () => {
    expect(panToBearing(0)).toBe(0) // facing -Z = North
    expect(panToBearing(-Math.PI / 2)).toBeCloseTo(90, 10) // facing +X = East
    expect(panToBearing(Math.PI / 2)).toBeCloseTo(270, 10) // facing -X = West
    expect(panToBearing(Math.PI)).toBeCloseTo(180, 9) // facing +Z = South
    expect(panToBearing(-Math.PI)).toBeCloseTo(180, 9)
  })

  it('treats Math.PI and -Math.PI as the same direction', () => {
    const viaPos = panToBearing(Math.PI)
    const viaNeg = panToBearing(-Math.PI)
    expect(Math.abs(viaPos - viaNeg)).toBeLessThan(1e-9)
    expect(normalizeDeg(viaPos)).toBeCloseTo(normalizeDeg(viaNeg), 9)
  })

  it('is clockwise-positive (NE at bearing 45)', () => {
    // pan -45° → camera yawed toward +X side → NE
    expect(panToBearing(-45 * RAD)).toBeCloseTo(45, 10)
  })
})

describe('bearingToPan (inverse round-trip)', () => {
  it('round-trips pans through bearings', () => {
    for (const pan of [-Math.PI, -Math.PI / 2, -0.3, 0, 0.7, Math.PI / 2, 2.5, Math.PI]) {
      expect(angDiff(bearingToPan(panToBearing(pan)), pan)).toBeLessThan(1e-9)
    }
  })

  it('round-trips integer bearings through pans', () => {
    for (let b = 0; b < 360; b += 15) {
      expect(panToBearing(bearingToPan(b))).toBeCloseTo(b, 9)
    }
  })

  it('stays inside (-π, π] like stored mark pans', () => {
    for (const b of [0, 45, 90, 135, 180, 225, 270, 315, 359]) {
      const pan = bearingToPan(b)
      expect(pan).toBeGreaterThan(-Math.PI - 1e-9)
      expect(pan).toBeLessThanOrEqual(Math.PI + 1e-9)
    }
  })
})

describe('bearingLabel (45° sectors centered on the points)', () => {
  it('classifies the sector boundaries', () => {
    expect(bearingLabel(22)).toBe('N')
    expect(bearingLabel(23)).toBe('NE')
    expect(bearingLabel(67)).toBe('NE')
    expect(bearingLabel(68)).toBe('E')
    expect(bearingLabel(112)).toBe('E')
    expect(bearingLabel(113)).toBe('SE')
    expect(bearingLabel(157)).toBe('SE')
    expect(bearingLabel(158)).toBe('S')
    expect(bearingLabel(202)).toBe('S')
    expect(bearingLabel(203)).toBe('SW')
    expect(bearingLabel(247)).toBe('SW')
    expect(bearingLabel(248)).toBe('W')
    expect(bearingLabel(292)).toBe('W')
    expect(bearingLabel(293)).toBe('NW')
    expect(bearingLabel(337)).toBe('NW')
    expect(bearingLabel(338)).toBe('N')
  })

  it('centers each cardinal point and normalizes out-of-range input', () => {
    expect(bearingLabel(0)).toBe('N')
    expect(bearingLabel(45)).toBe('NE')
    expect(bearingLabel(90)).toBe('E')
    expect(bearingLabel(135)).toBe('SE')
    expect(bearingLabel(180)).toBe('S')
    expect(bearingLabel(225)).toBe('SW')
    expect(bearingLabel(270)).toBe('W')
    expect(bearingLabel(315)).toBe('NW')
    expect(bearingLabel(-90)).toBe('W')
    expect(bearingLabel(-45)).toBe('NW')
    expect(bearingLabel(720 + 45)).toBe('NE')
  })
})

describe('pitchDegFromTilt', () => {
  it('converts radians to signed degrees (positive = up)', () => {
    expect(pitchDegFromTilt(0)).toBe(0)
    expect(pitchDegFromTilt(Math.PI / 6)).toBeCloseTo(30, 10)
    expect(pitchDegFromTilt(-Math.PI / 6)).toBeCloseTo(-30, 10)
  })
})

describe('formatHeading', () => {
  it('formats the work-order sample (looking 8° down)', () => {
    // bearing 326° (NW), tilt −8° (aimed below the horizon), 35mm
    expect(formatHeading(bearingToPan(326), -8 * RAD, 35)).toBe('NW 326° · pitch 8° down · 35mm')
  })

  it('labels positive tilt as up and zero tilt as level', () => {
    expect(formatHeading(bearingToPan(90), 8 * RAD, 50)).toBe('E 90° · pitch 8° up · 50mm')
    expect(formatHeading(0, 0, 24)).toBe('N 0° · pitch level · 24mm')
    // sub-degree tilt still reads level after rounding
    expect(formatHeading(0, 0.4 * RAD, 24)).toBe('N 0° · pitch level · 24mm')
  })

  it('carries 359.6° over to 0° in the bearing text', () => {
    expect(formatHeading(bearingToPan(359.6), 0, 35)).toBe('N 0° · pitch level · 35mm')
  })

  it('rounds bearing, pitch and focal length to integers', () => {
    const text = formatHeading(bearingToPan(325.6), -7.6 * RAD, 34.6)
    expect(text).toBe('NW 326° · pitch 8° down · 35mm')
  })
})
