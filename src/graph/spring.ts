/** A damped spring: `frequency` in radians per second, `damping` below 1. */
export interface Spring {
  frequency: number
  damping: number
}

/** Longest wait before a thought sets off, so births ripple oldest first. */
const BIRTH_SPREAD_MS = 2000
/** Time the slowest thought needs to come to rest once it has set off. */
const SETTLE_MS = 1600
export const BUILD_MS = BIRTH_SPREAD_MS + SETTLE_MS

/** The flight out: a small overshoot, then rest. */
const FLIGHT: Spring = { frequency: 6, damping: 0.68 }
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

/**
 * How far along its way out from the centre a thought is, `elapsed` ms into
 * the build: null before it is born, then 0 springing to 1. `rank` is its
 * position in data order as a fraction, and `seed` varies its stiffness so
 * neighbours move independently.
 */
export function expansion(elapsed: number, rank: number, seed: number): number | null {
  if (elapsed >= BUILD_MS) return 1
  const vary = (seed * 0.618034) % 1
  const local = elapsed - rank * BIRTH_SPREAD_MS - vary * 120
  if (local <= 0) return null
  const frequency = FLIGHT.frequency * (0.9 + 0.3 * vary)
  return 1 - springResidual(local / 1000, { frequency, damping: FLIGHT.damping })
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
