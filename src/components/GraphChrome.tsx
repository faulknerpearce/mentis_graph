import { useLayoutEffect, useRef, useState } from 'react'
import { Icon } from './Icon'

/** The one-line tip beside a hovered thought, kept inside the canvas. */
export function NodeTip({ x, y, maxWidth, text }: { x: number; y: number; maxWidth: number; text: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => setWidth(ref.current?.offsetWidth ?? 0), [text])
  const left = Math.max(0, Math.min(maxWidth - width, x + 12))
  return (
    <div className="node-tip" ref={ref} style={{ transform: `translate(${left}px, ${Math.max(0, y - 36)}px)` }}>
      {text}
    </div>
  )
}

export function ZoomControls({
  onZoomOut,
  onZoomIn,
  onFit,
}: {
  onZoomOut: () => void
  onZoomIn: () => void
  onFit: () => void
}) {
  return (
    <div className="zoom-controls glass">
      <button type="button" onClick={onZoomOut} aria-label="Zoom out" title="Zoom out">
        <Icon name="minus" />
      </button>
      <button type="button" onClick={onZoomIn} aria-label="Zoom in" title="Zoom in">
        <Icon name="plus" />
      </button>
      <button type="button" onClick={onFit} aria-label="Fit to screen" title="Fit to screen">
        <Icon name="fit" />
      </button>
    </div>
  )
}
