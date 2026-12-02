/** Round-4 features: flying objects (mark altitude) and motion-preset data. */

import { describe, expect, it } from 'vitest'
import { ShotEvaluator } from '@engine/evaluate'
import { createProject, createEntity, createActorMark } from '@engine/schema'

describe('flying objects: mark altitude drives the evaluator', () => {
  it('an object with raised marks travels through the air', () => {
    const doc = createProject('F')
    const scene = doc.scenes[0]!
    const shot = scene.shots[0]!
    shot.duration = 4
    const plate = createEntity('prop.plate', 'Plate', { x: 0, y: 0, z: 0 })
    scene.entities.push(plate)
    const m1 = createActorMark({ x: 0, y: 0.8, z: 0 }, 0, 'walk')
    const m2 = createActorMark({ x: 4, y: 3, z: -2 }, 4, 'walk')
    m1.easeIn = m1.easeOut = m2.easeIn = m2.easeOut = 0
    scene.blocking[0]!.tracks.push({ entityId: plate.id, marks: [m1, m2] })

    const ev = new ShotEvaluator(scene, shot)
    const start = ev.evaluate(0).entities.find((e) => e.entityId === plate.id)!
    const mid = ev.evaluate(2).entities.find((e) => e.entityId === plate.id)!
    const end = ev.evaluate(4).entities.find((e) => e.entityId === plate.id)!
    expect(start.position.y).toBeCloseTo(0.8, 2)
    expect(end.position.y).toBeCloseTo(3, 2)
    // Mid-flight it is strictly between the two altitudes — really flying.
    expect(mid.position.y).toBeGreaterThan(0.8)
    expect(mid.position.y).toBeLessThan(3.01)
  })
})

