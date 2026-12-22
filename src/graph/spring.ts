/** A damped spring: `frequency` in radians per second, `damping` below 1. */
export interface Spring {
  frequency: number
  damping: number
}

/** A dragged thought snapping home: quick, with a few visible wobbles. */
const SNAP: Spring = { frequency: 19, damping: 0.24 }
export const SNAP_MS = 1100

/**
 * What is left of a displacement `seconds` after letting go of a spring at
 * rest: 1 at the start, ringing down to 0.
 */
export function springResidual(seconds: number, { frequency, damping }: Spring): number {
  const damped = frequency * Math.sqrt(1 - damping * damping)
  return (
    Math.exp(-damping * frequency * seconds) *
    (Math.cos(damped * seconds) + ((damping * frequency) / damped) * Math.sin(damped * seconds))
  )
}

/** Share of a drag's displacement left `elapsed` ms after release. */
export function snapBack(elapsed: number): number {
  return elapsed >= SNAP_MS ? 0 : springResidual(elapsed / 1000, SNAP)
}

/** A drag that follows the pointer at first and never stretches past `limit`. */
export function rubberBand(dx: number, dy: number, limit: number): { x: number; y: number } {
  const scale = limit / (limit + Math.hypot(dx, dy))
  return { x: dx * scale, y: dy * scale }
}
