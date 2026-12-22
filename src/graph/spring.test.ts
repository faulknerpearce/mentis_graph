import { describe, expect, it } from 'vitest'
import { project } from './projection'
import { rubberBand, snapBack, SNAP_MS } from './spring'
import { buildPosition, scatterInk, scatterPosition } from './strands'

describe('build', () => {
  const rest = { x: 90, y: -40, z: 0 }
  const at = () => ({ x: 0, y: 0, z: 0 })
  const snapshots = Array.from({ length: 9 }, (_, i) =>
    Float32Array.from([10 * i + 10, -5 * i, 0]),
  )

  it('holds a thought unborn until its turn', () => {
    expect(buildPosition(snapshots, 0, rest, 0.1, 0.9, at())).toBe(false)
  })

  it('ends on the settled picture', () => {
    const out = at()
    buildPosition(snapshots, 0, rest, 1, 0.999, out)
    expect(out).toEqual({ x: 90, y: -40, z: 0 })
  })

  it('moves without jumps between pictures', () => {
    let last = at()
    for (let t = 0.005; t <= 1; t += 0.005) {
      const out = at()
      buildPosition(snapshots, 0, rest, t, 0, out)
      expect(Math.hypot(out.x - last.x, out.y - last.y)).toBeLessThan(4)
      last = out
    }
  })
})

describe('flat build', () => {
  const rest = { x: 90, y: -40, z: 0 }
  const at = () => ({ x: 0, y: 0, z: 0 })

  it('gives thoughts of the same age their own timing', () => {
    const progress = Array.from({ length: 20 }, (_, i) =>
      scatterPosition(null, i, rest, 0.4, 0.5, at()),
    )
    expect(new Set(progress).size).toBeGreaterThan(10)
  })

  it('has every thought home, and every link drawn, at the end', () => {
    for (let i = 0; i < 200; i++) {
      expect(scatterPosition(null, i, rest, 0.999, 0.999, at())).toBe(1)
    }
    expect(scatterInk(1)).toEqual({ chains: 1, cross: expect.closeTo(1) })
  })

  it('holds cross-links back until chains have joined', () => {
    expect(scatterInk(0.5)).toEqual({ chains: expect.closeTo(0.6), cross: 0 })
  })
})

describe('drag spring', () => {
  it('never stretches past its limit', () => {
    const pull = rubberBand(10_000, 0, 90)
    expect(pull.x).toBeLessThan(90)
    expect(pull.y).toBe(0)
  })

  it('swings past home and comes to rest', () => {
    expect(snapBack(0)).toBe(1)
    const swing = Array.from({ length: SNAP_MS / 10 }, (_, i) => snapBack(i * 10))
    expect(Math.min(...swing)).toBeLessThan(0)
    expect(snapBack(SNAP_MS)).toBe(0)
  })
})

describe('project', () => {
  const out = () => ({ x: 0, y: 0, depth: 0, scale: 1 })

  it('brings a side point to the front after a quarter turn', () => {
    const view = project(-100, 0, 0, { yaw: Math.PI / 2, pitch: 0, distance: 1000 }, out())
    expect(view.x).toBeCloseTo(0)
    expect(view.depth).toBeCloseTo(100)
    expect(view.scale).toBeGreaterThan(1)
  })

  it('keeps heights while turning without tilt', () => {
    const view = project(0, 40, 0, { yaw: 1.2, pitch: 0, distance: 1000 }, out())
    expect(view.y).toBeCloseTo(40)
  })
})
