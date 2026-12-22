import { describe, expect, it } from 'vitest'
import { project } from './projection'
import { BUILD_MS, expansion, rubberBand, snapBack, SNAP_MS } from './spring'

describe('expansion', () => {
  it('holds a thought unborn until its turn', () => {
    expect(expansion(100, 0.9, 1)).toBeNull()
  })

  it('has every thought at rest when the build ends', () => {
    for (const rank of [0, 0.5, 0.999]) {
      for (let seed = 0; seed < 50; seed++) {
        expect(expansion(BUILD_MS - 1, rank, seed)).toBeCloseTo(1, 1)
      }
    }
    expect(expansion(BUILD_MS, 0.999, 3)).toBe(1)
  })

  it('overshoots only slightly on the way', () => {
    let peak = 0
    for (let t = 0; t < BUILD_MS; t += 10) peak = Math.max(peak, expansion(t, 0, 0) ?? 0)
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThan(1.1)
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
