// ShotCrew: shared end-frame advisory policy. See MODIFICATIONS.md.
export interface WallHit {
  entityId: string
  name: string
  distance: number
  wall: boolean
}

export interface WallAdvisory {
  code: 'end_frame_wall'
  timeSec: number
  entityId: string
  entityName: string
  distanceMeters: number
  coveredRays: number
}

export const lastFrameTime = (duration: number, fps: number) =>
  (Math.max(1, Math.round(duration * fps)) - 1) / fps

// Earlier imported projects lack architectural tags. Match structural names,
// while leaving furniture ("靠墙卡座", "wall clock") outside this fallback.
export function wallName(name: string) {
  return /(?:^|[\s_-])(?:wall(?:\s+segment)?(?:\s+\d+)?|partition)$/i.test(name) ||
    /(?:墙(?:[东西南北左右前后中上下内外一二三层端侧段面\d（）()、\s]|$)[^墙]{0,10})$/.test(name) &&
    !/靠墙|壁灯|挂件|时钟|墙纸|墙上/.test(name)
}

export function wallAdvisory(timeSec: number, cast: (x: number, y: number) => WallHit | undefined): WallAdvisory | undefined {
  const center = cast(0, 0)
  // A nearby first-hit wall across the central area is advisory. A distant
  // background plane, narrow jamb, or unobstructed center is ordinary staging.
  if (!center?.wall || center.distance > 8 || center.distance < .05) return
  let coveredRays = 1
  for (const x of [-.5, 0, .5]) for (const y of [-.5, 0, .5]) {
    if (x === 0 && y === 0) continue
    const hit = cast(x, y)
    if (hit?.entityId === center.entityId && hit.wall && hit.distance <= 8) coveredRays++
  }
  if (coveredRays < 5) return
  return {code: 'end_frame_wall', timeSec, entityId: center.entityId,
    entityName: center.name, distanceMeters: Number(center.distance.toFixed(3)), coveredRays}
}
