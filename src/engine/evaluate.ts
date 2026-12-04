/**
 * The heart of Blockout: state(t).
 *
 * ShotEvaluator compiles a (scene, shot) pair into precomputed travel legs
 * and answers "where is everything at time t?" as a PURE function — no wall
 * clock, no incremental state. Playback, video export, stills, and glTF
 * baking all call the same evaluator, which is what makes exports
 * deterministic across machines.
 */

import { assetSpec, entityHeight } from './assets'
import { verticalFov } from './camera'
import { easedProgress, lerp, lerpAngle, smoothstep } from './easing'
import { GAITS, checkSpeed, type SpeedVerdict } from './gaits'
import { Path, headingOf } from './path'
import { RigNoise } from './rigs'
import type {
  ActorMark,
  CameraMark,
  CameraState,
  Entity,
  EntityState,
  GaitId,
  MarkBase,
  PartTrack,
  Scene,
  Shot,
  ShotState,
  V3
} from './types'

/**
 * Interpolate two joint-offset maps (missing keys read as 0). Returns
 * undefined when both sides are empty so unposed actors stay allocation-free.
 */
function lerpJoints(
  from: Record<string, number> | undefined,
  to: Record<string, number> | undefined,
  u: number
): Record<string, number> | undefined {
  if (!from && !to) return undefined
  const out: Record<string, number> = {}
  const keys = new Set([...Object.keys(from ?? {}), ...Object.keys(to ?? {})])
  for (const key of keys) {
    out[key] = (from?.[key] ?? 0) + ((to?.[key] ?? 0) - (from?.[key] ?? 0)) * u
  }
  return out
}

interface Leg<M extends MarkBase> {
  from: M
  to: M
  departTime: number
  arriveTime: number
  path: Path
  /** Cumulative travel distance at the start of this leg. */
  distanceBefore: number
}

function buildLegs<M extends MarkBase>(marks: M[]): Leg<M>[] {
  const sorted = [...marks].sort((a, b) => a.time - b.time)
  const legs: Leg<M>[] = []
  let distanceBefore = 0
  for (let i = 0; i < sorted.length - 1; i++) {
    const from = sorted[i]!
    const to = sorted[i + 1]!
    // A hold reaching past the next mark's arrival would leave a 1ms
    // teleport; truncate the hold so there is always a real travel window.
    const departTime = Math.min(from.time + from.hold, Math.max(from.time, to.time - 0.1))
    const arriveTime = to.time > departTime ? to.time : departTime + 0.001
    const points: V3[] = [from.position, ...(to.via ?? []), to.position]
    const path = new Path(points)
    legs.push({ from, to, departTime, arriveTime, path, distanceBefore })
    distanceBefore += path.length
  }
  return legs
}

/** Displacement below this is a pose change in place, not a walk. */
const STATIONARY_PATH_TOLERANCE = 0.02

/**
 * Gait while inside a leg. A leg with (near-)zero path length never moves the
 * body: it is a pose hold (same gait at both ends) or an in-place pose morph
 * (first half the departure pose, second half the arrival pose) — never a
 * walk, because nobody is walking. A zero-length leg toward a travelling gait
 * can't start walking either, so it holds the departure pose. Legs with real
 * displacement carry the body with the arrival gait when that gait travels,
 * else keep the historical walk-there behaviour (sit target still walked to).
 */
function legGait(leg: Leg<ActorMark>, u: number): GaitId {
  if (leg.path.length < STATIONARY_PATH_TOLERANCE) {
    if (leg.from.gait === leg.to.gait) return leg.from.gait
    if (GAITS[leg.to.gait].travels) return leg.from.gait
    return u < 0.5 ? leg.from.gait : leg.to.gait
  }
  return GAITS[leg.to.gait].travels ? leg.to.gait : 'walk'
}

/** Per-joint legal radian ranges. Mirrors the write-side contract
 *  (blockoutOperations JOINT_RADIAN_LIMITS); duplicated here because this file
 *  is a managed copy of the renderer fork and must stay self-contained. */
const JOINT_RADIAN_LIMITS: Record<string, [number, number]> = {
  shoulderLX: [-3.2, 3.2], shoulderRX: [-3.2, 3.2],
  shoulderLZ: [-2.7, 2.7], shoulderRZ: [-2.7, 2.7],
  elbowL: [-2.7, 2.7], elbowR: [-2.7, 2.7],
  hipLX: [-2.7, 2.7], hipRX: [-2.7, 2.7],
  hipLZ: [-1.6, 1.6], hipRZ: [-1.6, 1.6],
  kneeL: [-2.7, 2.7], kneeR: [-2.7, 2.7],
  torsoX: [-1.6, 1.6], torsoY: [-1.5, 1.5], torsoZ: [-1.0, 1.0],
  headX: [-0.85, 0.85], headY: [-1.5, 1.5], headZ: [-0.85, 0.85],
}

/** Any |value| above this cannot be a legal radian (write-side schema bound):
 *  it must be a degrees-era leftover, so the whole set is read as degrees. */
const JOINT_RADIANS_HARD_LIMIT = 3.5

/** One joint source (a static pose's params or a single mark's joints) after
 *  unit cleanup. */
interface NormalizedJoints {
  joints: Record<string, number>
  /** The key/value that proved this source is degrees-era; null when radians. */
  suspect: readonly [string, number] | null
  /** Keys still out of range after degree conversion (clamped). */
  clamped: string[]
}

/**
 * Safe degradation for stored joints that predate the radians contract
 * (issue_3fb8fecc): e.g. hipLX:45 written as degrees into a radians field used
 * to swing the thigh to the shoulder. Any |value| > the schema bound proves
 * THIS SOURCE is a degrees-era set, so convert the whole set by π/180 and clamp
 * whatever is still out of range.
 *
 * Detection must run per source, BEFORE static pose joints and mark joints are
 * layered: two individually legal radian sets (3.0 + 1.0) may sum past the
 * bound, but that sum proves nothing about their units (issue degree-joint
 * false positive). Never feed out-of-range joints to the renderer; a note so
 * the upper layer can ask for a re-save is attached where a conversion really
 * happened.
 */
function normalizeJointSource(joints: Record<string, number>): NormalizedJoints {
  const entries = Object.entries(joints)
  const suspect = entries.find(([, value]) => Math.abs(value) > JOINT_RADIANS_HARD_LIMIT) ?? null
  if (!suspect) return { joints, suspect: null, clamped: [] }
  const clamped: string[] = []
  const out: Record<string, number> = {}
  for (const [key, value] of entries) {
    let rad = value * Math.PI / 180
    const range = JOINT_RADIAN_LIMITS[key]
    const limit = range ? range[1] : JOINT_RADIANS_HARD_LIMIT
    if (Math.abs(rad) > limit) {
      rad = Math.max(-limit, Math.min(limit, rad))
      clamped.push(key)
    }
    out[key] = rad
  }
  return { joints: out, suspect, clamped }
}

/** Human-facing explanation for one converted source; names the side so the
 *  upper layer knows whether the static pose or the keyframe needs a re-save. */
function jointLegacyNote(source: NormalizedJoints, side: 'static' | 'track'): string {
  const suspect = source.suspect!
  const label = side === 'static' ? '静态姿态关节' : '关键帧关节'
  const clamped = source.clamped.length
    ? `，${source.clamped.join('、')} 换算后仍超出关节活动范围，已夹取`
    : ''
  return `${label} ${suspect[0]}=${suspect[1]} 为旧版度数制（弧度上限 ${JOINT_RADIANS_HARD_LIMIT}），已自动按度数换算为弧度后再求值${clamped}，建议重新保存该${side === 'static' ? '实体姿态' : '关键帧'}以写入标准弧度`
}

/** Combine several converted sources of one layer into one note payload. */
function mergeNormalizedSources(sources: (NormalizedJoints | null)[]): NormalizedJoints | null {
  let merged: NormalizedJoints | null = null
  for (const source of sources) {
    if (!source?.suspect) continue
    if (!merged) merged = { joints: source.joints, suspect: source.suspect, clamped: [...source.clamped] }
    else merged.clamped.push(...source.clamped)
  }
  if (merged) merged.clamped = [...new Set(merged.clamped)]
  return merged
}


/** Evaluate a mark track at time t: position, heading, progress info. */
function evaluateTrack<M extends MarkBase>(
  marks: M[],
  legs: Leg<M>[],
  t: number
): {
  position: V3
  travelHeading: number | null
  distanceTravelled: number
  speed: number
  leg: Leg<M> | null
  /** Mark we are at / most recently arrived at (null while travelling). */
  atMark: M | null
  legProgress: number
} {
  const sorted = [...marks].sort((a, b) => a.time - b.time)
  const first = sorted[0]!
  // Only handle "before the first mark" here — holding AT a mark is the
  // legs loop's job, which respects the truncated departure time (a hold
  // reaching past the next mark's arrival is shortened, not honored).
  if (legs.length === 0 || t <= first.time) {
    return {
      position: first.position,
      travelHeading: null,
      distanceTravelled: 0,
      speed: 0,
      leg: null,
      atMark: first,
      legProgress: 0
    }
  }
  for (const leg of legs) {
    if (t < leg.departTime) {
      // Holding at leg.from
      return {
        position: leg.from.position,
        travelHeading: null,
        distanceTravelled: leg.distanceBefore,
        speed: 0,
        leg: null,
        atMark: leg.from,
        legProgress: 0
      }
    }
    if (t <= leg.arriveTime) {
      const u = (t - leg.departTime) / (leg.arriveTime - leg.departTime)
      const progress = easedProgress(u, leg.from.easeOut, leg.to.easeIn)
      const d = progress * leg.path.length
      // Finite-difference instantaneous speed (pure in t).
      const du = 0.001
      const p2 = easedProgress(Math.min(1, u + du), leg.from.easeOut, leg.to.easeIn)
      const speed =
        ((p2 - progress) * leg.path.length) / (du * (leg.arriveTime - leg.departTime))
      return {
        position: leg.path.pointAt(d),
        travelHeading: leg.path.length > 0.001 ? leg.path.headingAt(d) : null,
        distanceTravelled: leg.distanceBefore + d,
        speed,
        leg,
        atMark: null,
        legProgress: u
      }
    }
  }
  const last = legs[legs.length - 1]!
  return {
    position: last.to.position,
    travelHeading: null,
    distanceTravelled: last.distanceBefore + last.path.length,
    speed: 0,
    leg: null,
    atMark: last.to,
    legProgress: 1
  }
}

function absoluteRotation(result: ReturnType<typeof evaluateTrack<ActorMark>>, entity: Entity) {
  if (!result.leg) return result.atMark?.rotation
  const {from, to} = result.leg
  if (!from.rotation && !to.rotation) return undefined
  const base = {x: entity.transform.rotationX ?? 0, y: entity.transform.rotationY, z: entity.transform.rotationZ ?? 0}
  const a = from.rotation ?? { ...base, y: from.arriveHeading ?? base.y }
  const b = to.rotation ?? { ...base, y: to.arriveHeading ?? base.y }
  const u = easedProgress(result.legProgress, from.easeOut, to.easeIn)
  return {x: lerpAngle(a.x,b.x,u), y: lerpAngle(a.y,b.y,u), z: lerpAngle(a.z,b.z,u)}
}

/** Visibility changes on arrival. Marks with no visibility leave it intact. */
function visibleAt(entity:Entity, changes:ActorMark[], time:number) {
  for (let i=changes.length-1;i>=0;i--) {
    const mark=changes[i]!
    if(mark.time<=time)return mark.visible
  }
  return entity.visible
}

/** Evaluate a sampled affine curve without accumulating state between frames. */
export function evaluatePart(track: PartTrack, time: number): number[] | null {
  const keys = track.keys
  let lo = 0, hi = keys.length
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1
    if (keys[mid]![0] <= time) lo = mid
    else hi = mid
  }
  const [start, a] = keys[lo]!
  const next = keys[lo + 1]
  if (!a || !next?.[1] || time <= start) return a
  const target = next[1]
  const u = (time - start) / (next[0] - start)
  return a.map((value, i) => lerp(value, target[i]!, u))
}

export interface SpeedWarning {
  entityId: string | 'camera'
  entityName: string
  fromMarkId: string
  toMarkId: string
  legIndex: number
  verdict: Exclude<SpeedVerdict, { ok: true }>
  gait: GaitId
}

/**
 * Effective subject height per pose, as a fraction of standing height.
 * Mirrors the builder geometry in the renderer (builders.ts): crouching
 * bends the knees and drops the hips, sitting drops onto the seat height,
 * lying tips the body prone, and a fall slumps the figure.
 */
const POSE_HEIGHT_RATIO: Record<GaitId, number> = {
  stand: 1.0,
  walk: 1.0,
  jog: 1.0,
  run: 1.0,
  gesture: 1.0,
  crouch: 0.7,
  sit: 0.74,
  lie: 0.26,
  fall: 0.38
}

/** heightMeters clamp (kept in sync with the renderer's personParams.ts). */
const HEIGHT_METERS_MIN = 0.75
const HEIGHT_METERS_MAX = 2.3

export class ShotEvaluator {
  readonly scene: Scene
  readonly shot: Shot
  private cameraLegs: Leg<CameraMark>[]
  private entityLegs = new Map<string, { entity: Entity; marks: ActorMark[]; legs: Leg<ActorMark>[]; visibility: ActorMark[]; parts?: PartTrack[] }>()
  private partsByEntity = new Map<string, PartTrack[]>()
  private staticJointsByEntity = new Map<string, Record<string, number>>()
  /** Static poses whose joints were degrees-era and got converted. */
  private staticJointsLegacy = new Map<string, NormalizedJoints>()
  /** Mark joints normalized once per mark (unit cleanup is per mark source). */
  private markJointsCache = new WeakMap<ActorMark, NormalizedJoints | null>()
  private rigNoise: RigNoise
  private staticEntities: Entity[] = []

  constructor(scene: Scene, shot: Shot) {
    this.scene = scene
    this.shot = shot
    this.cameraLegs = shot.camera.marks.length >= 2 ? buildLegs(shot.camera.marks) : []
    this.rigNoise = new RigNoise(shot.camera.rig, shot.camera.seed)

    const take = scene.blocking.find((b) => b.id === shot.blockingTakeId) ?? scene.blocking[0]
    const tracked = new Set<string>()
    if (take) {
      for (const track of take.tracks) {
        const entity = scene.entities.find((e) => e.id === track.entityId)
        if (!entity) continue
        if(track.parts?.length)this.partsByEntity.set(entity.id,track.parts)
        if(!track.marks.length)continue
        tracked.add(entity.id)
        this.entityLegs.set(entity.id, {
          entity,
          marks: track.marks,
          visibility: track.marks.filter(m => m.visible !== undefined).sort((a, b) => a.time - b.time),
          parts: track.parts,
          legs: track.marks.length >= 2 ? buildLegs(track.marks) : []
        })
        const sorted = [...track.marks].sort((a, b) => a.time - b.time)
        this.trackFirstTime.set(entity.id, sorted[0]!.time)
        // Boarding marks: on arrival, the entity rides the target entity.
        for (const mark of sorted) {
          if (mark.attachTo) {
            this.boardMarks.set(entity.id, [...(this.boardMarks.get(entity.id) ?? []), mark])
          }
        }
      }
    }
    this.staticEntities = scene.entities.filter((e) => !tracked.has(e.id))
    for (const entity of scene.entities) {
      const joints = Object.entries(entity.params ?? {}).flatMap(([key, value]) =>
        key.startsWith('joint_') && typeof value === 'number' && value !== 0
          ? [[key.slice(6), value] as const]
          : []
      )
      if (joints.length) {
        // Normalize the static pose on its own, before any mark is layered in.
        const normalized = normalizeJointSource(Object.fromEntries(joints))
        this.staticJointsByEntity.set(entity.id, normalized.joints)
        if (normalized.suspect) this.staticJointsLegacy.set(entity.id, normalized)
      }
    }
  }

  /** First mark time per tracked entity (marriage applies before this). */
  private trackFirstTime = new Map<string, number>()
  /** Boarding marks per entity, in time order. */
  private boardMarks = new Map<string, import('./types').ActorMark[]>()
  /** Cached boarding offsets, keyed by mark id (pure per document). */
  private boardOffsets = new Map<string, { x: number; y: number; z: number; rotY: number }>()

  /** Unit-normalized joints of one mark, cached per mark source. */
  private jointsOfMark(mark: ActorMark | null | undefined): NormalizedJoints | null {
    if (!mark) return null
    const cached = this.markJointsCache.get(mark)
    if (cached !== undefined) return cached
    const normalized = mark.joints ? normalizeJointSource(mark.joints) : null
    this.markJointsCache.set(mark, normalized)
    return normalized
  }

  /** Position + heading of one entity at time t (for boarding offsets). */
  private poseOf(entityId: string, t: number): { position: V3; heading: number } {
    const trackInfo = this.entityLegs.get(entityId)
    if (trackInfo) {
      const r = evaluateTrack(trackInfo.marks, trackInfo.legs, t)
      const heading =
        absoluteRotation(r, trackInfo.entity)?.y ??
        r.atMark?.arriveHeading ??
        r.travelHeading ??
        this.lastTravelHeading(trackInfo.legs, t) ??
        trackInfo.entity.transform.rotationY
      return { position: r.position, heading }
    }
    const entity = this.scene.entities.find((e) => e.id === entityId)
    return entity
      ? { position: entity.transform.position, heading: entity.transform.rotationY }
      : { position: { x: 0, y: 0, z: 0 }, heading: 0 }
  }

  /**
   * Boarding: after arriving at a mark with attachTo, the entity follows the
   * target vehicle at the offset captured at boarding time — walk to the bus
   * door at mark 3, then ride the bus wherever it goes.
   */
  private resolveBoardings(
    entities: EntityState[],
    time: number,
    trackLegacyByEntity: Map<string, NormalizedJoints>
  ): void {
    if (this.boardMarks.size === 0) return
    const byId = new Map(entities.map((e) => [e.entityId, e]))
    for (const [entityId, marks] of this.boardMarks) {
      // Latest boarding already reached at this time wins.
      let active: import('./types').ActorMark | null = null
      for (const m of marks) if (time >= m.time) active = m
      if (!active?.attachTo) continue
      const rider = byId.get(entityId)
      const vehicle = byId.get(active.attachTo)
      if (!rider || !vehicle) continue

      let offset = this.boardOffsets.get(active.id)
      if (!offset) {
        const vAtBoard = this.poseOf(active.attachTo, active.time)
        const dx = active.position.x - vAtBoard.position.x
        const dz = active.position.z - vAtBoard.position.z
        const cos = Math.cos(vAtBoard.heading)
        const sin = Math.sin(vAtBoard.heading)
        offset = {
          x: dx * cos - dz * sin,
          y: active.position.y - vAtBoard.position.y,
          z: dx * sin + dz * cos,
          rotY: active.arriveHeading !== undefined ? active.arriveHeading - vAtBoard.heading : 0
        }
        this.boardOffsets.set(active.id, offset)
      }

      const cos = Math.cos(vehicle.heading)
      const sin = Math.sin(vehicle.heading)
      rider.position = {
        x: vehicle.position.x + offset.x * cos + offset.z * sin,
        y: vehicle.position.y + offset.y,
        z: vehicle.position.z - offset.x * sin + offset.z * cos
      }
      rider.heading = vehicle.heading + offset.rotY
      rider.gait = 'stand'
      rider.speed = vehicle.speed
      rider.distanceTravelled = vehicle.distanceTravelled
      const boardingJoints = this.jointsOfMark(active)
      if (boardingJoints) {
        rider.joints = { ...boardingJoints.joints }
        if (boardingJoints.suspect) trackLegacyByEntity.set(entityId, boardingJoints)
      }
    }
  }

  evaluate(t: number): ShotState {
    const time = Math.min(Math.max(0, t), this.shot.duration)
    const entities: EntityState[] = []
    /** Track (mark) sources converted from degrees, keyed by entity id. */
    const trackLegacyByEntity = new Map<string, NormalizedJoints>()

    for (const { entity, marks, legs, visibility, parts } of this.entityLegs.values()) {
      const r = evaluateTrack(marks, legs, time)
      const rotation = absoluteRotation(r, entity)
      const arriveHeading = r.atMark?.arriveHeading ?? (r.leg && time === r.leg.arriveTime ? r.leg.to.arriveHeading : undefined)
      const heading =
        rotation?.y ?? arriveHeading ?? r.travelHeading ?? this.lastTravelHeading(legs, time) ?? entity.transform.rotationY
      const visible = visibleAt(entity,visibility,time)
      // Gait: holding, the gait of the mark we're at; inside a leg, per
      // legGait (hold/morph in place, travel gait with real displacement).
      const gait: GaitId = r.leg ? legGait(r.leg, r.legProgress) : (r.atMark?.gait ?? 'stand')
      // Joints: hold the mark's pose at a mark; interpolate between the
      // departure and arrival marks' poses while travelling (eased with the
      // same curve as the travel itself so limbs land with the body).
      const fromJoints = r.leg ? this.jointsOfMark(r.leg.from) : null
      const toJoints = r.leg ? this.jointsOfMark(r.leg.to) : null
      const holdJoints = r.leg ? null : this.jointsOfMark(r.atMark)
      const joints = r.leg
        ? lerpJoints(
            fromJoints?.joints,
            toJoints?.joints,
            easedProgress(r.legProgress, r.leg.from.easeOut, r.leg.to.easeIn)
          )
        : holdJoints
          ? { ...holdJoints.joints }
          : undefined
      const trackLegacy = mergeNormalizedSources([fromJoints, toJoints, holdJoints])
      if (trackLegacy) trackLegacyByEntity.set(entity.id, trackLegacy)
      entities.push({
        entityId: entity.id,
        position: r.position,
        heading,
        ...(rotation || entity.transform.rotationX !== undefined ? {rotationX: rotation?.x ?? entity.transform.rotationX} : {}),
        ...(rotation || entity.transform.rotationZ !== undefined ? {rotationZ: rotation?.z ?? entity.transform.rotationZ} : {}),
        ...(visible !== undefined ? {visible} : {}),
        ...(parts?.length ? {parts: Object.fromEntries(parts.map(part => [part.name, evaluatePart(part, time)]))} : {}),
        gait,
        distanceTravelled: r.distanceTravelled,
        speed: r.speed,
        joints
      })
    }

    for (const entity of this.staticEntities) {
      const pose = entity.params?.pose
      entities.push({
        entityId: entity.id,
        position: entity.transform.position,
        heading: entity.transform.rotationY,
        ...(entity.transform.rotationX !== undefined ? {rotationX: entity.transform.rotationX} : {}),
        ...(entity.transform.rotationZ !== undefined ? {rotationZ: entity.transform.rotationZ} : {}),
        ...(entity.visible !== undefined ? {visible: entity.visible} : {}),
        ...(this.partsByEntity.has(entity.id)?{parts:Object.fromEntries(
          this.partsByEntity.get(entity.id)!.map(part=>[part.name,evaluatePart(part,time)]))}:{}),
        gait: typeof pose === 'string' && Object.hasOwn(GAITS, pose) ? pose as GaitId : 'stand',
        distanceTravelled: 0,
        speed: 0
      })
    }

    this.resolveBoardings(entities, time, trackLegacyByEntity)
    this.resolveMarriages(entities, time)

    // Boarding can replace the track's joint offsets. Layer the authored
    // offsets onto the final track pose, including riders and unmarked actors.
    for (const entity of entities) {
      const base = this.staticJointsByEntity.get(entity.entityId)
      if (base) {
        const offsets = new Map(Object.entries(base))
        for (const [key, value] of Object.entries(entity.joints ?? {})) {
          if (value !== 0) offsets.set(key, (offsets.get(key) ?? 0) + value)
        }
        entity.joints = Object.fromEntries(offsets)
      }
      const staticLegacy = this.staticJointsLegacy.get(entity.entityId)
      const trackLegacy = trackLegacyByEntity.get(entity.entityId)
      const notes = [
        staticLegacy ? jointLegacyNote(staticLegacy, 'static') : null,
        trackLegacy ? jointLegacyNote(trackLegacy, 'track') : null
      ].filter((note): note is string => Boolean(note))
      if (notes.length) entity.jointsLegacyNote = notes.join('；')
    }

    return { time, camera: this.evaluateCamera(time, entities), entities }
  }

  /**
   * Married entities ride their parent: world pose = parent pose ∘ the local
   * offset captured at marry time. Own blocking marks override the marriage.
   * Multiple passes resolve chains (rider on cart on truck); marry-time
   * cycle guards keep this finite.
   */
  private resolveMarriages(entities: EntityState[], time: number): void {
    const byId = new Map(entities.map((e) => [e.entityId, e]))
    for (let pass = 0; pass < 4; pass++) {
      let changed = false
      for (const entity of this.scene.entities) {
        if (!entity.attachedTo || !entity.attachedLocal) continue
        // Own marks win — but only once they begin: a married rider with a
        // track starting at t=8 rides the vehicle until 8s, then walks its
        // own marks (stepping OFF the plane after it lands).
        const firstMark = this.trackFirstTime.get(entity.id)
        if (firstMark !== undefined && time >= firstMark) continue
        const child = byId.get(entity.id)
        const parent = byId.get(entity.attachedTo)
        if (!child || !parent) continue
        const local = entity.attachedLocal
        const cosH = Math.cos(parent.heading)
        const sinH = Math.sin(parent.heading)
        const nx = parent.position.x + local.x * cosH + local.z * sinH
        const ny = parent.position.y + local.y
        const nz = parent.position.z - local.x * sinH + local.z * cosH
        const nh = parent.heading + local.rotY
        if (
          Math.abs(child.position.x - nx) > 1e-9 ||
          Math.abs(child.position.y - ny) > 1e-9 ||
          Math.abs(child.position.z - nz) > 1e-9 ||
          Math.abs(child.heading - nh) > 1e-9
        ) {
          changed = true
        }
        child.position = { x: nx, y: ny, z: nz }
        child.heading = nh
        // Ride the parent's motion for animation purposes (a married cart's
        // wheels spin with the truck); the pose itself comes from params.pose.
        child.speed = parent.speed
        child.distanceTravelled = parent.distanceTravelled
      }
      if (!changed) break
    }
  }

  private lastTravelHeading<M extends MarkBase>(legs: Leg<M>[], t: number): number | null {
    // Heading held after finishing a leg = tangent at that leg's end.
    let latest: Leg<M> | null = null
    for (const leg of legs) {
      if (t >= leg.arriveTime && leg.path.length > 0.001) latest = leg
    }
    if (!latest) return null
    return latest.path.headingAt(latest.path.length)
  }

  private evaluateCamera(time: number, entities: EntityState[]): CameraState {
    const cam = this.shot.camera
    const marks = cam.marks

    let position: V3
    let pan: number
    let tilt: number
    let roll: number
    let focalLength: number
    let focusDistance: number | undefined

    if (marks.length === 0) {
      // Sane default: eye-height, pulled back, aimed at origin.
      position = { x: 5, y: 1.6, z: 5 }
      pan = headingOf({ x: -5, y: 0, z: -5 })
      tilt = 0
      roll = 0
      focalLength = 35
      focusDistance = undefined
    } else if (marks.length === 1) {
      const m = marks[0]!
      position = m.position
      pan = m.pan
      tilt = m.tilt
      roll = m.roll
      focalLength = m.focalLength
      focusDistance = m.focusDistance
    } else {
      const r = evaluateTrack(marks, this.cameraLegs, time)
      position = r.position
      if (r.leg) {
        const u = smoothstep(easedProgress(r.legProgress, r.leg.from.easeOut, r.leg.to.easeIn))
        pan = lerpAngle(r.leg.from.pan, r.leg.to.pan, u)
        tilt = lerpAngle(r.leg.from.tilt, r.leg.to.tilt, u)
        roll = lerpAngle(r.leg.from.roll, r.leg.to.roll, u)
        focalLength = lerp(r.leg.from.focalLength, r.leg.to.focalLength, u)
        const f0 = r.leg.from.focusDistance
        const f1 = r.leg.to.focusDistance
        focusDistance = f0 !== undefined && f1 !== undefined ? lerp(f0, f1, u) : (f1 ?? f0)
      } else {
        const m = r.atMark!
        pan = m.pan
        tilt = m.tilt
        roll = m.roll
        focalLength = m.focalLength
        focusDistance = m.focusDistance
      }
    }

    // Car mount: marks are in the mount entity's local frame.
    if (cam.rig === 'carMount' && cam.mountEntityId) {
      const mount = entities.find((e) => e.entityId === cam.mountEntityId)
      if (mount) {
        // Rotate the camera's local offset by the mount's heading
        // (Y-rotation: x' = x cosθ + z sinθ, z' = -x sinθ + z cosθ).
        const cosH = Math.cos(mount.heading)
        const sinH = Math.sin(mount.heading)
        const lx = position.x
        const lz = position.z
        position = {
          x: mount.position.x + lx * cosH + lz * sinH,
          y: mount.position.y + position.y,
          z: mount.position.z - lx * sinH + lz * cosH
        }
        pan = pan + mount.heading
      }
    }

    // Aim lock: point at the tracked subject regardless of how the position
    // moves (marks, recorded flights, mounts, presets) — the drone-following-
    // the-plane shot. Runs after mounts (aim from the FINAL position) and
    // before rig noise so handheld/steadicam texture still layers on top.
    // If marks set a focusDistance, focus is pulled to the subject's live
    // distance; deep focus (undefined) stays deep.
    if (cam.trackEntityId) {
      const subject = entities.find((e) => e.entityId === cam.trackEntityId)
      const docEntity = this.scene.entities.find((e) => e.id === cam.trackEntityId)
      if (subject && docEntity) {
        const aimUp = entityHeight(docEntity.assetId, docEntity.transform.scale, docEntity.params) * 0.8
        const dx = subject.position.x - position.x
        const dy = subject.position.y + aimUp - position.y
        const dz = subject.position.z - position.z
        const flat = Math.hypot(dx, dz)
        if (flat > 1e-4 || Math.abs(dy) > 1e-4) {
          pan = headingOf({ x: dx, y: 0, z: dz })
          tilt = Math.atan2(dy, Math.max(flat, 1e-4))
          if (focusDistance !== undefined) {
            focusDistance = Math.max(0.3, Math.hypot(dx, dy, dz))
          }
        }
      }
    }

    const noise = this.rigNoise.offsetAt(time, cam.rigIntensity)
    return {
      position: {
        x: position.x + noise.dx,
        y: position.y + noise.dy,
        z: position.z + noise.dz
      },
      pan: pan + noise.dpan,
      tilt: tilt + noise.dtilt,
      roll: roll + noise.droll,
      focalLength,
      focusDistance,
      vfov: verticalFov(cam.sensorId, focalLength, this.shot.aspect)
    }
  }

  /** Speed sanity warnings for every travel leg in the shot's blocking. */
  warnings(): SpeedWarning[] {
    const out: SpeedWarning[] = []
    for (const { entity, legs, visibility } of this.entityLegs.values()) {
      const spec = assetSpec(entity.assetId)
      legs.forEach((leg, i) => {
        const duration = leg.arriveTime - leg.departTime
        if (duration <= 0 || leg.path.length < 0.05 || visibleAt(entity,visibility,(leg.arriveTime+leg.departTime)/2)===false) return
        const impliedSpeed = leg.path.length / duration
        const verdict = checkSpeed(leg.to.gait, impliedSpeed, spec.speedScale)
        if (!verdict.ok) {
          out.push({
            entityId: entity.id,
            entityName: entity.label?.text || entity.name,
            fromMarkId: leg.from.id,
            toMarkId: leg.to.id,
            legIndex: i,
            verdict,
            gait: leg.to.gait
          })
        }
      })
    }
    return out
  }

  /**
   * 180°-rule check: if consecutive camera marks sit on opposite sides of
   * the axis of action (the line between the two principal people, sampled
   * at each mark's time), the cut/move crosses the line and screen direction
   * flips. Returns the mark indices (1-based) of each crossing.
   */
  lineCrossings(): { fromMark: number; toMark: number }[] {
    const people = this.scene.entities.filter((e) => e.assetId.startsWith('person.') && !e.excludeFromExport)
    if (people.length < 2) return []
    const a = people[0]!.id
    const b = people[1]!.id
    const marks = [...this.shot.camera.marks].sort((x, y) => x.time - y.time)
    if (marks.length < 2) return []

    const sideAt = (camPos: V3, t: number): number => {
      if(people.slice(0,2).some(entity=>visibleAt(entity,this.entityLegs.get(entity.id)?.visibility??[],t)===false))return 0
      const pa = this.poseOf(a, t).position
      const pb = this.poseOf(b, t).position
      const axisX = pb.x - pa.x
      const axisZ = pb.z - pa.z
      if (axisX * axisX + axisZ * axisZ < 0.01) return 0 // subjects overlap
      const relX = camPos.x - pa.x
      const relZ = camPos.z - pa.z
      const cross = axisX * relZ - axisZ * relX
      return Math.abs(cross) < 0.2 ? 0 : Math.sign(cross)
    }

    const crossings: { fromMark: number; toMark: number }[] = []
    let prevSide = 0
    let prevIndex = 0
    marks.forEach((mark, i) => {
      const side = sideAt(mark.position, mark.time)
      if (side !== 0) {
        if (prevSide !== 0 && side !== prevSide) {
          crossings.push({ fromMark: prevIndex + 1, toMark: i + 1 })
        }
        prevSide = side
        prevIndex = i
      }
    })
    return crossings
  }

  /** Path polylines for viewport/diagram rendering. */
  paths(): { entityId: string | 'camera'; color?: string; points: V3[] }[] {
    const out: { entityId: string | 'camera'; color?: string; points: V3[] }[] = []
    for (const { entity, legs } of this.entityLegs.values()) {
      for (const leg of legs) {
        out.push({ entityId: entity.id, color: entity.label?.color, points: leg.path.polyline() })
      }
    }
    for (const leg of this.cameraLegs) {
      out.push({ entityId: 'camera', points: leg.path.polyline() })
    }
    return out
  }

  /**
   * Pose-aware subject height for auto-framing UIs: the subject's height at
   * `time` — a seated/crouched/prone figure occupies less of the frame than
   * a standing one, so framing on the standing height aims too high.
   *
   * The pose comes from the blocking track (the gait of the mark being
   * travelled toward / held at, matching evaluate()); an entity without
   * marks falls back to its authored `params.pose`, then 'stand'.
   */
  subjectHeight(entityId: string, time: number): number {
    const e = this.scene.entities.find((x) => x.id === entityId)
    if (!e) return 1.7
    const standH = this.standingHeight(e)
    // Poses only reshape built-in humanoids; vehicles/props keep the asset height.
    if (!this.isBuiltinPerson(e)) return standH
    return standH * POSE_HEIGHT_RATIO[this.gaitAt(e, time)]
  }

  private isBuiltinPerson(e: Entity): boolean {
    return e.assetId.startsWith('person.') && !e.sourceFile
  }

  /**
   * Standing height of an entity. Built-in people honor `heightMeters`
   * ahead of the height multiplier (same priority as the renderer's
   * personParams.ts); everything else uses the asset-spec height.
   */
  private standingHeight(e: Entity): number {
    if (this.isBuiltinPerson(e)) {
      const meters = e.params?.heightMeters
      if (typeof meters === 'number' && Number.isFinite(meters)) {
        return Math.min(HEIGHT_METERS_MAX, Math.max(HEIGHT_METERS_MIN, meters))
      }
    }
    return entityHeight(e.assetId, e.transform.scale, e.params)
  }

  /** The entity's gait at `time`: track mark gait if tracked, else params.pose. */
  private gaitAt(e: Entity, time: number): GaitId {
    const info = this.entityLegs.get(e.id)
    if (info) {
      const r = evaluateTrack(info.marks, info.legs, time)
      return r.leg ? r.leg.to.gait : (r.atMark?.gait ?? 'stand')
    }
    const pose = e.params?.pose
    return typeof pose === 'string' && pose in GAITS ? (pose as GaitId) : 'stand'
  }
}
