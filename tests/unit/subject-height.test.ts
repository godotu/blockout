/** Pose-aware subjectHeight: camera auto-framing must aim at the pose, not the standing height. */

import { describe, expect, it } from 'vitest'
import { ShotEvaluator } from '@engine/evaluate'
import { createProject, createEntity, createActorMark } from '@engine/schema'
import type { GaitId } from '@engine/types'

const MAN_STAND_H = 1.78 // asset-spec height of person.man

function fixture(opts: { pose?: string; heightMeters?: number; marks?: { time: number; gait: GaitId }[] } = {}) {
  const doc = createProject('P')
  const scene = doc.scenes[0]!
  const shot = scene.shots[0]!
  const man = createEntity('person.man', 'Man', { x: 0, y: 0, z: 0 })
  if (opts.pose) man.params = { ...man.params, pose: opts.pose }
  if (opts.heightMeters !== undefined) man.params = { ...man.params, heightMeters: opts.heightMeters }
  if (opts.marks) {
    scene.blocking[0]!.tracks.push({
      entityId: man.id,
      marks: opts.marks.map((m) => createActorMark({ x: 0, y: 0, z: 0 }, m.time, m.gait))
    })
  }
  scene.entities.push(man)
  return { scene, shot, entityId: man.id }
}

describe('subjectHeight is pose-aware', () => {
  it('returns the standing height for stand and travel gaits', () => {
    for (const pose of ['stand', 'walk', 'jog', 'run', 'gesture']) {
      const { scene, shot, entityId } = fixture({ pose })
      const ev = new ShotEvaluator(scene, shot)
      expect(ev.subjectHeight(entityId, 0)).toBeCloseTo(MAN_STAND_H, 6)
    }
  })

  it('sits: ~0.74 × standing height', () => {
    const { scene, shot, entityId } = fixture({ pose: 'sit' })
    const ev = new ShotEvaluator(scene, shot)
    expect(ev.subjectHeight(entityId, 0)).toBeCloseTo(MAN_STAND_H * 0.74, 6)
  })

  it('crouches: ~0.70 × standing height', () => {
    const { scene, shot, entityId } = fixture({ pose: 'crouch' })
    const ev = new ShotEvaluator(scene, shot)
    expect(ev.subjectHeight(entityId, 0)).toBeCloseTo(MAN_STAND_H * 0.7, 6)
  })

  it('lies: ~0.26 × standing height', () => {
    const { scene, shot, entityId } = fixture({ pose: 'lie' })
    const ev = new ShotEvaluator(scene, shot)
    expect(ev.subjectHeight(entityId, 0)).toBeCloseTo(MAN_STAND_H * 0.26, 6)
  })

  it('falls: ~0.38 × standing height', () => {
    const { scene, shot, entityId } = fixture({ pose: 'fall' })
    const ev = new ShotEvaluator(scene, shot)
    expect(ev.subjectHeight(entityId, 0)).toBeCloseTo(MAN_STAND_H * 0.38, 6)
  })

  it('heightMeters wins over the asset height for built-in people', () => {
    const { scene, shot, entityId } = fixture({ pose: 'sit', heightMeters: 2.0 })
    const ev = new ShotEvaluator(scene, shot)
    expect(ev.subjectHeight(entityId, 0)).toBeCloseTo(2.0 * 0.74, 6)
  })

  it('marks take priority over params.pose (track gait wins)', () => {
    // Authored pose is 'lie', but the blocking says the actor is sitting at t=2.
    const { scene, shot, entityId } = fixture({
      pose: 'lie',
      marks: [
        { time: 0, gait: 'stand' },
        { time: 2, gait: 'sit' }
      ]
    })
    const ev = new ShotEvaluator(scene, shot)
    expect(ev.subjectHeight(entityId, 2)).toBeCloseTo(MAN_STAND_H * 0.74, 6)
  })

  it('non-person assets keep the plain asset height', () => {
    const doc = createProject('P')
    const scene = doc.scenes[0]!
    const shot = scene.shots[0]!
    const sedan = createEntity('vehicle.sedan', 'Sedan', { x: 0, y: 0, z: 0 })
    sedan.params = { pose: 'lie' } // meaningless for a car — must be ignored
    scene.entities.push(sedan)
    const ev = new ShotEvaluator(scene, shot)
    expect(ev.subjectHeight(sedan.id, 0)).toBeCloseTo(1.45, 6)
  })

  it('unknown entities fall back to a person-scale height', () => {
    const { scene, shot } = fixture()
    const ev = new ShotEvaluator(scene, shot)
    expect(ev.subjectHeight('nope', 0)).toBe(1.7)
  })
})
