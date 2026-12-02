import type { TelemetryPoint } from '../types/lab'

export interface ChartSeries {
  key: keyof TelemetryPoint
  label: string
  color: string
  unit?: string
  stepped?: boolean
  scaleMax?: number
}

interface TimeSeriesChartProps {
  title: string
  subtitle?: string
  data: TelemetryPoint[]
  series: ChartSeries[]
  height?: number
  yUnit?: string
}

export function TimeSeriesChart({
  title,
  subtitle,
  data,
  series,
  height = 190,
  yUnit = '',
}: TimeSeriesChartProps) {
  const width = 620
  const padL = 44
  const padR = 14
  const padT = 14
  const padB = 24
  const plotW = width - padL - padR
  const plotH = height - padT - padB

  const rawValues: number[] = []
  for (const pt of data) {
    for (const s of series) {
      const v = Number(pt[s.key])
      if (Number.isFinite(v)) rawValues.push(s.scaleMax ? (v / s.scaleMax) * 100 : v)
    }
  }

  const maxVal = Math.max(1, ...(rawValues.length ? rawValues : [10]))
  const minVal = Math.min(0, ...(rawValues.length ? rawValues : [0]))
  const span = Math.max(1, maxVal - minVal)

  const buildPath = (s: ChartSeries) => {
    if (data.length === 0) return ''
    return data
      .map((pt, idx) => {
        const x = padL + (data.length === 1 ? plotW / 2 : (idx / (data.length - 1)) * plotW)
        const raw = Number(pt[s.key])
        const v = s.scaleMax ? (raw / s.scaleMax) * 100 : raw
        const y = padT + plotH - ((v - minVal) / span) * plotH
        if (idx === 0) return `M ${x.toFixed(1)} ${y.toFixed(1)}`
        if (s.stepped) {
          const prevRaw = Number(data[idx - 1][s.key])
          const prevV = s.scaleMax ? (prevRaw / s.scaleMax) * 100 : prevRaw
          const prevY = padT + plotH - ((prevV - minVal) / span) * plotH
          return `L ${x.toFixed(1)} ${prevY.toFixed(1)} L ${x.toFixed(1)} ${y.toFixed(1)}`
        }
        return `L ${x.toFixed(1)} ${y.toFixed(1)}`
      })
      .join(' ')
  }

  const gridLines = [0, 0.25, 0.5, 0.75, 1]

  return (
    <div className="eng-panel chart-card">
      <div className="chart-header">
        <div>
          <h4>{title}</h4>
          {subtitle && <span className="muted-sub">{subtitle}</span>}
        </div>
        <div className="chart-legend">
          {series.map((s) => {
            const latest = data.length > 0 ? Number(data[data.length - 1][s.key]) : 0
            return (
              <span key={String(s.key)} className="legend-item">
                <i style={{ background: s.color }} />
                {s.label}: <strong>{Number.isFinite(latest) ? latest.toFixed(s.unit === 'A' ? 2 : 1) : '0'}</strong>
                {s.unit || ''}
              </span>
            )
          })}
        </div>
      </div>

      <svg viewBox={`0 0 ${width} ${height}`} className="chart-svg" role="img" aria-label={title}>
        {gridLines.map((frac) => {
          const y = padT + plotH * frac
          const val = maxVal - span * frac
          return (
            <g key={frac}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} className="chart-grid-line" />
              <text x={padL - 6} y={y + 3} textAnchor="end" className="chart-axis-text">
                {val >= 1000 ? `${(val / 1000).toFixed(1)}k` : val.toFixed(val < 10 ? 1 : 0)}
                {frac === 0 ? yUnit : ''}
              </text>
            </g>
          )
        })}

        {data.length > 1 &&
          [0, Math.floor((data.length - 1) / 2), data.length - 1].map((idx, k) => {
            const x = padL + (idx / (data.length - 1)) * plotW
            return (
              <text key={`${idx}-${k}`} x={x} y={height - 6} textAnchor="middle" className="chart-axis-text">
                {data[idx]?.tLabel}
              </text>
            )
          })}

        {series.map((s) => (
          <path
            key={String(s.key)}
            d={buildPath(s)}
            fill="none"
            stroke={s.color}
            strokeWidth="2"
            strokeLinejoin="round"
          />
        ))}
      </svg>
    </div>
  )
}
