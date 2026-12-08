import { useEffect, useRef } from 'react'
import { envelopeGainAt, orderedEnvelope, type GainPoint } from './audioEffects'

interface EnvelopePlotProps {
  points: readonly GainPoint[]
  duration: number
  position?: number
  onSeek?: (time: number) => void
  className?: string
}

export function EnvelopePlot({ points, duration, position, onSeek, className = '' }: EnvelopePlotProps) {
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const extent = Math.max(duration, points.reduce((end, point) => Math.max(end, point.time), 0), 0.001)

  useEffect(() => {
    const graphic = canvas.current
    const draw = graphic?.getContext('2d')
    if (!graphic || !draw) return

    const ordered = orderedEnvelope(points)
    const width = graphic.width
    const height = graphic.height
    const minimum = Math.min(-12, ...ordered.map((point) => point.gainDb))
    const maximum = Math.max(6, ...ordered.map((point) => point.gainDb))
    const x = (time: number) => 6 + Math.max(0, Math.min(1, time / extent)) * (width - 12)
    const y = (db: number) => 5 + (maximum - db) / (maximum - minimum) * (height - 10)

    draw.clearRect(0, 0, width, height)
    draw.lineWidth = 1
    for (const db of [minimum, 0, maximum]) {
      draw.strokeStyle = db === 0 ? '#4a4a4e' : '#313238'
      draw.beginPath()
      draw.moveTo(0, y(db))
      draw.lineTo(width, y(db))
      draw.stroke()
    }
    for (let index = 1; index < 8; index += 1) {
      const grid = x(index / 8 * extent)
      draw.strokeStyle = '#313238'
      draw.beginPath()
      draw.moveTo(grid, 0)
      draw.lineTo(grid, height)
      draw.stroke()
    }
    draw.beginPath()
    draw.strokeStyle = '#8cc8e8'
    draw.lineWidth = 2
    const stops = [0, ...ordered.map((point) => point.time), extent]
    for (let frame = 0; frame <= 180; frame += 1) stops.push(frame * extent / 180)
    stops.sort((left, right) => left - right)
    for (const time of stops) draw.lineTo(x(time), y(20 * Math.log10(envelopeGainAt(ordered, time))))
    draw.stroke()

    draw.fillStyle = '#8cc8e8'
    for (const point of ordered) {
      draw.beginPath()
      draw.arc(x(point.time), y(point.gainDb), 3.3, 0, Math.PI * 2)
      draw.fill()
    }
    if (position !== undefined) {
      draw.strokeStyle = '#dfbd77'
      draw.lineWidth = 1.3
      draw.beginPath()
      draw.moveTo(x(position), 0)
      draw.lineTo(x(position), height)
      draw.stroke()
    }
  }, [extent, points, position])

  return (
    <canvas className={`yue-envelope-plot ${className}`} width={760} height={105} ref={canvas}
      role="img" aria-label={`输出增益包络，${points.length} 个关键点`}
      onClick={(event) => {
        if (!onSeek) return
        const bounds = event.currentTarget.getBoundingClientRect()
        const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width))
        onSeek(ratio * extent)
      }} />
  )
}
