export interface Camera {
  /** Turn about the vertical axis, in radians. */
  yaw: number
  /** Tilt towards the viewer, in radians. */
  pitch: number
  /** Viewing distance from the centre of the graph, in graph units. */
  distance: number
}

export interface Projected {
  /** Position on the view plane, centred on the graph's axis. */
  x: number
  y: number
  /** Positive towards the viewer. */
  depth: number
  /** Size factor at that depth. */
  scale: number
}

/**
 * Turn a point about the vertical axis, tilt it, and lay it on the view plane
 * with a mild perspective, written into `out`.
 */
export function project(x: number, y: number, z: number, camera: Camera, out: Projected): Projected {
  const cosYaw = Math.cos(camera.yaw)
  const sinYaw = Math.sin(camera.yaw)
  const cosPitch = Math.cos(camera.pitch)
  const sinPitch = Math.sin(camera.pitch)
  const side = x * cosYaw + z * sinYaw
  const front = z * cosYaw - x * sinYaw
  const up = y * cosPitch - front * sinPitch
  const depth = y * sinPitch + front * cosPitch
  const scale = camera.distance / Math.max(camera.distance * 0.2, camera.distance - depth)
  out.x = side * scale
  out.y = up * scale
  out.depth = depth
  out.scale = scale
  return out
}
