import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Theme } from '../hooks/useTheme'
import { linkEnd } from '../graph/buildGraph'
import { project, type Camera, type Projected } from '../graph/projection'
import {
  BUILD_MS,
  buildPosition,
  seedPositions,
  settleStrands,
  strandRadius,
  type Point,
} from '../graph/strands'
import { CANVAS, mixColor, withAlpha } from '../theme/palette'
import type { GraphData, GraphLink, GraphNode } from '../types'
import { NodeTip, ZoomControls } from './GraphChrome'
import type { FocusRequest } from './ThoughtGraph'

interface SpaceGraphProps {
  data: GraphData
  selectedId: string | null
  /** Nodes outside this set are dimmed; null dims nothing. */
  highlight: Set<string> | null
  theme: Theme
  resetKey: number
  focus: FocusRequest | null
  /** Whether the graph turns on its own. */
  turning: boolean
  onSelect: (node: GraphNode | null) => void
}

type SpaceNode = GraphNode & Point

interface Body {
  node: SpaceNode
  rank: number
  /** Index into the build's snapshots. */
  order: number
  /** Where it was drawn last frame, in screen pixels. */
  view: Projected & { radius: number; born: boolean }
}

/** Radians per millisecond of the idle turn: one revolution in three minutes. */
const TURN_RATE = (2 * Math.PI) / 180000
/** Radians turned per pixel dragged. */
const DRAG_TURN = 0.006
const START_PITCH = 0.28
const MAX_PITCH = 1.3
const CLICK_MOVE_TOLERANCE_PX = 6
const HIT_PADDING_PX = 8
const MIN_ZOOM = 0.4
const MAX_ZOOM = 8

/**
 * The graph as a flat-drawn ball turning on its vertical axis: solid discs with
 * a darker rim and thin straight links, with depth read from the motion.
 */
export function SpaceGraph({
  data,
  selectedId,
  highlight,
  theme,
  resetKey,
  focus,
  turning,
  onSelect,
}: SpaceGraphProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const cameraRef = useRef<Camera>({ yaw: 0, pitch: START_PITCH, distance: 1 })
  const zoomRef = useRef(1)
  /** Screen offset of the graph's centre, used to centre a focused thought. */
  const panRef = useRef({ x: 0, y: 0 })
  const radiusRef = useRef(1)
  const posRef = useRef(new Map<string, Point>())
  const lastResetKeyRef = useRef(resetKey)
  /** When the build's first frame was drawn; null until then. */
  const buildStartRef = useRef<number | null>(null)
  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect

  const [size, setSize] = useState({ width: 0, height: 0 })
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null)
  const hoveredId = hover?.id ?? null
  const activeId = hoveredId ?? selectedId

  const linkCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const link of data.links) {
      for (const end of [linkEnd(link.source), linkEnd(link.target)]) {
        counts.set(end, (counts.get(end) ?? 0) + 1)
      }
    }
    return counts
  }, [data.links])

  const { bodies, byId, links, snapshots } = useMemo(() => {
    if (lastResetKeyRef.current !== resetKey) {
      posRef.current.clear()
      lastResetKeyRef.current = resetKey
    }
    const warm = posRef.current.size > 0
    // The clock starts on the first frame, so settling never eats into the build.
    if (!warm) buildStartRef.current = null
    const seeds = seedPositions(data.nodes.length, 3)
    const nodes: SpaceNode[] = data.nodes.map((n, i) => ({
      ...n,
      ...(posRef.current.get(n.id) ?? seeds[i]),
      size: strandRadius(linkCounts.get(n.id) ?? 0, n.thought.importance),
    }))
    const links: GraphLink[] = data.links.map((l) => ({ ...l }))
    const snapshots = settleStrands(nodes, links, linkCounts, { warm, dimensions: 3 })

    const ages = [...nodes].sort((a, b) => a.time - b.time || a.thought.index - b.thought.index)
    const age = new Map(ages.map((n, i) => [n.id, i]))
    const bodies: Body[] = nodes.map((node, order) => ({
      node,
      rank: age.get(node.id)! / nodes.length,
      order,
      view: { x: 0, y: 0, depth: 0, scale: 1, radius: 0, born: false },
    }))
    let radius = 1
    for (const { x, y, z, id } of nodes) {
      posRef.current.set(id, { x, y, z })
      radius = Math.max(radius, Math.hypot(x, y, z))
    }
    radiusRef.current = radius
    return { bodies, byId: new Map(bodies.map((b) => [b.node.id, b])), links, snapshots }
  }, [data, linkCounts, resetKey])

  // Read by the frame loop, which outlives any one render.
  const sceneRef = useRef({ bodies, byId, links, snapshots, selectedId, activeId, highlight, theme, size, turning })
  sceneRef.current = { bodies, byId, links, snapshots, selectedId, activeId, highlight, theme, size, turning }

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const update = () => {
      const { width, height } = el.getBoundingClientRect()
      setSize({ width: Math.floor(width), height: Math.floor(height) })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let frame = 0
    let last = performance.now()

    const draw = (now: number) => {
      frame = requestAnimationFrame(draw)
      const delta = Math.min(50, now - last)
      last = now
      const {
        bodies, byId, links, snapshots, selectedId, activeId, highlight, theme, size, turning,
      } = sceneRef.current
      const { width, height } = size
      if (!width || !height) return
      const palette = CANVAS[theme]
      const camera = cameraRef.current
      // The graph holds still while a thought is being read.
      if (turning && !still && !activeId) camera.yaw += delta * TURN_RATE
      camera.distance = radiusRef.current * 4

      const ratio = window.devicePixelRatio || 1
      if (canvas.width !== width * ratio || canvas.height !== height * ratio) {
        canvas.width = width * ratio
        canvas.height = height * ratio
        canvas.style.width = `${width}px`
        canvas.style.height = `${height}px`
      }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      ctx.fillStyle = palette.background
      ctx.fillRect(0, 0, width, height)

      const fit = (0.48 * Math.min(width, height)) / radiusRef.current
      const unit = fit * zoomRef.current
      const centreX = width / 2 + panRef.current.x
      const centreY = height / 2 + panRef.current.y
      if (bodies.length > 0) buildStartRef.current ??= now
      const t = still ? 1 : Math.min(1, (now - (buildStartRef.current ?? now)) / BUILD_MS)
      const at = { x: 0, y: 0, z: 0 }

      for (const body of bodies) {
        const { node, view } = body
        if (t >= 1) {
          view.born = true
          project(node.x, node.y, node.z, camera, view)
        } else {
          view.born = buildPosition(snapshots, body.order, node, t, body.rank, at)
          if (!view.born) continue
          project(at.x, at.y, at.z, camera, view)
        }
        view.x = centreX + view.x * unit
        view.y = centreY + view.y * unit
        view.radius = Math.max(1.6, node.size * view.scale * unit)
      }

      const dimLinks = selectedId != null
      const lit: [Body, Body][] = []
      const sequence = new Path2D()
      const other = new Path2D()
      for (const link of links) {
        const a = byId.get(linkEnd(link.source))
        const b = byId.get(linkEnd(link.target))
        if (!a?.view.born || !b?.view.born) continue
        if (a.node.id === activeId || b.node.id === activeId) {
          lit.push([a, b])
          continue
        }
        const path = link.category === 'sequence' ? sequence : other
        path.moveTo(a.view.x, a.view.y)
        path.lineTo(b.view.x, b.view.y)
      }
      ctx.lineCap = 'round'
      ctx.lineWidth = 0.8
      ctx.strokeStyle = withAlpha(palette.label, dimLinks ? 0.06 : 0.13)
      ctx.stroke(other)
      ctx.strokeStyle = withAlpha(palette.label, dimLinks ? 0.1 : 0.4)
      ctx.stroke(sequence)
      ctx.lineWidth = 1.4
      for (const [a, b] of lit) {
        ctx.beginPath()
        ctx.moveTo(a.view.x, a.view.y)
        ctx.lineTo(b.view.x, b.view.y)
        ctx.strokeStyle = withAlpha((a.node.id === activeId ? b : a).node.color, 0.85)
        ctx.stroke()
      }

      // Far to near, so nearer discs cover farther ones.
      const order = bodies.filter((b) => b.view.born).sort((a, b) => a.view.depth - b.view.depth)
      const rims = new Map<string, string>()
      for (const { node, view } of order) {
        const dimmed = Boolean(highlight && !highlight.has(node.id))
        const retired = node.status === 'retired'
        let rim = rims.get(node.color)
        if (!rim) rims.set(node.color, (rim = mixColor(node.color, '#000000', 0.45)))
        ctx.globalAlpha = dimmed ? palette.dimOpacity : retired ? 0.6 : 1
        ctx.beginPath()
        ctx.arc(view.x, view.y, view.radius, 0, 2 * Math.PI)
        // A retired thought is an open ring.
        ctx.fillStyle = retired ? palette.background : node.color
        ctx.fill()
        ctx.lineWidth = Math.min(2.5, Math.max(0.8, view.radius * 0.18))
        ctx.strokeStyle = retired ? node.color : rim
        ctx.stroke()
        if (node.id === activeId) {
          ctx.beginPath()
          ctx.arc(view.x, view.y, view.radius + 4, 0, 2 * Math.PI)
          ctx.lineWidth = 1.4
          ctx.strokeStyle = palette.selectedStroke
          ctx.stroke()
        }
      }
      ctx.globalAlpha = 1
    }

    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [])

  // Turn a picked thought to the front and bring it to the middle.
  useEffect(() => {
    const body = focus && sceneRef.current.byId.get(focus.id)
    if (!body) return
    const { x, y, z } = body.node
    const camera = cameraRef.current
    camera.yaw = Math.atan2(x, z)
    zoomRef.current = Math.max(zoomRef.current, 2)
    const { size } = sceneRef.current
    const unit = ((0.48 * Math.min(size.width, size.height)) / radiusRef.current) * zoomRef.current
    const view = project(x, y, z, camera, { x: 0, y: 0, depth: 0, scale: 1 })
    panRef.current = { x: -view.x * unit, y: -view.y * unit }
  }, [focus])

  const zoomBy = useCallback((factor: number) => {
    const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoomRef.current * factor))
    const applied = next / zoomRef.current
    zoomRef.current = next
    panRef.current = { x: panRef.current.x * applied, y: panRef.current.y * applied }
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let down: { x: number; y: number; lastX: number; lastY: number; turning: boolean } | null = null

    const bodyAt = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect()
      const x = event.clientX - rect.left
      const y = event.clientY - rect.top
      let best: Body | null = null
      for (const body of sceneRef.current.bodies) {
        const { view } = body
        if (!view.born || Math.hypot(view.x - x, view.y - y) > view.radius + HIT_PADDING_PX) continue
        if (!best || view.depth > best.view.depth) best = body
      }
      return { body: best, x, y }
    }

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return
      canvas.setPointerCapture(event.pointerId)
      const { clientX: x, clientY: y } = event
      down = { x, y, lastX: x, lastY: y, turning: false }
    }
    const onPointerMove = (event: PointerEvent) => {
      if (down) {
        const { clientX: x, clientY: y } = event
        down.turning ||= Math.hypot(x - down.x, y - down.y) > CLICK_MOVE_TOLERANCE_PX
        if (down.turning) {
          const camera = cameraRef.current
          camera.yaw += (x - down.lastX) * DRAG_TURN
          camera.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, camera.pitch - (y - down.lastY) * DRAG_TURN))
          setHover(null)
        }
        down.lastX = x
        down.lastY = y
        return
      }
      const { body, x, y } = bodyAt(event)
      setHover(body ? { id: body.node.id, x, y } : null)
      canvas.style.cursor = body ? 'pointer' : 'grab'
    }
    const onPointerUp = (event: PointerEvent) => {
      if (event.button !== 0 || !down) return
      const { turning } = down
      down = null
      if (!turning) onSelectRef.current(bodyAt(event).body?.node ?? null)
    }
    const onPointerCancel = () => {
      down = null
    }
    const onPointerLeave = () => setHover(null)
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      zoomBy(Math.exp(-event.deltaY * 0.0015))
    }

    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointermove', onPointerMove)
    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('pointercancel', onPointerCancel)
    canvas.addEventListener('pointerleave', onPointerLeave)
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('pointercancel', onPointerCancel)
      canvas.removeEventListener('pointerleave', onPointerLeave)
      canvas.removeEventListener('wheel', onWheel)
    }
  }, [zoomBy])

  const hovered = hover ? byId.get(hover.id)?.node : undefined

  return (
    <div className="graph-canvas" ref={containerRef}>
      <canvas ref={canvasRef} />
      {hover && hovered && (
        <NodeTip
          x={hover.x}
          y={hover.y}
          maxWidth={size.width}
          text={`${hovered.thoughtType} #${hovered.thought.index} · ${linkCounts.get(hovered.id) ?? 0} links`}
        />
      )}
      <ZoomControls
        onZoomOut={() => zoomBy(1 / 1.4)}
        onZoomIn={() => zoomBy(1.4)}
        onFit={() => {
          zoomRef.current = 1
          panRef.current = { x: 0, y: 0 }
          cameraRef.current.pitch = START_PITCH
        }}
      />
    </div>
  )
}
