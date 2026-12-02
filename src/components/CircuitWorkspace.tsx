import { useMemo, useState } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  Info,
  RotateCw,
  ShieldCheck,
  Upload,
} from 'lucide-react'
import { findComponentByType } from '../data/hardwareCatalog'
import { getPinAbsolutePosition, getPartSize, runCircuitErc } from '../engine/erc'
import type {
  ErcIssue,
  ErcSeverity,
  HardwareComponent,
  PlacedPart,
  Wire,
  WireEndpoint,
} from '../types/lab'

interface CircuitWorkspaceProps {
  catalog: HardwareComponent[]
  parts: PlacedPart[]
  setParts: React.Dispatch<React.SetStateAction<PlacedPart[]>>
  wires: Wire[]
  setWires: React.Dispatch<React.SetStateAction<Wire[]>>
  onLoadPreset: () => void
  onGenerateCodeFromCircuit: () => void
}

function PartGraphic({
  type,
  comp,
}: {
  type: string
  comp?: HardwareComponent
}) {
  if (comp?.images.front) {
    return (
      <div className="part-photo-wrap">
        <img src={comp.images.front} alt={comp.name} className="part-real-img" draggable={false} />
      </div>
    )
  }

  if (type === 'breadboard') {
    return (
      <svg viewBox="0 0 120 70" className="part-svg">
        <rect x="3" y="4" width="114" height="62" rx="6" fill="#e8ecec" stroke="#aab8bf" strokeWidth="2" />
        <rect x="9" y="10" width="102" height="4" fill="#e65d66" />
        <rect x="9" y="17" width="102" height="4" fill="#5796d8" />
        {Array.from({ length: 24 }, (_, i) =>
          Array.from({ length: 4 }, (_, j) => (
            <circle key={`${i}-${j}`} cx={12 + i * 4.2} cy={28 + j * 4.5} r="1.1" fill="#7d8d95" />
          )),
        )}
        <rect x="9" y="47" width="102" height="3" fill="#c4ccd0" />
        {Array.from({ length: 24 }, (_, i) =>
          Array.from({ length: 3 }, (_, j) => (
            <circle key={`b${i}-${j}`} cx={12 + i * 4.2} cy={54 + j * 3.5} r="1.1" fill="#7d8d95" />
          )),
        )}
      </svg>
    )
  }

  if (type === 'mke_s02') {
    return (
      <svg viewBox="0 0 120 70" className="part-svg">
        <rect x="14" y="8" width="92" height="54" rx="6" fill="#14532d" stroke="#22c55e" strokeWidth="1.5" />
        <circle cx="60" cy="28" r="13" fill="#92400e" stroke="#fbbf24" strokeWidth="1.5" />
        <path d="M51 28 Q56 22 60 28 T69 28" fill="none" stroke="#fde047" strokeWidth="2" />
        <text x="60" y="54" textAnchor="middle" fill="#dcfce7" fontSize="9">
          MKE-S02 LDR
        </text>
      </svg>
    )
  }

  if (type === 'arduino' || type === 'esp32' || type === 'stm32') {
    return (
      <svg viewBox="0 0 120 70" className="part-svg">
        <rect x="16" y="8" width="88" height="54" rx="6" fill="#176caa" stroke="#65baff" />
        <rect x="40" y="20" width="38" height="28" rx="3" fill="#222d3b" stroke="#9db5c8" />
        {Array.from({ length: 8 }, (_, i) => (
          <rect key={i} x={20 + i * 10} y="4" width="4" height="5" fill="#d5b46b" />
        ))}
        {Array.from({ length: 8 }, (_, i) => (
          <rect key={i} x={20 + i * 10} y="61" width="4" height="5" fill="#d5b46b" />
        ))}
        <circle cx="90" cy="18" r="3" fill="#45e0a0" />
      </svg>
    )
  }

  if (type === 'resistor') {
    return (
      <svg viewBox="0 0 120 70" className="part-svg">
        <path d="M5 35 H36 M84 35 H115" stroke="#b9c8d4" strokeWidth="3" />
        <rect x="36" y="23" width="48" height="24" rx="8" fill="#d8c49b" stroke="#8c7652" />
        <path d="M48 23v24 M57 23v24 M72 23v24" stroke="#b65d35" strokeWidth="4" />
      </svg>
    )
  }

  if (type === 'led') {
    return (
      <svg viewBox="0 0 120 70" className="part-svg">
        <path d="M32 39v25 M74 39v25" stroke="#bac7d3" strokeWidth="3" />
        <path d="M30 38 Q8 14 51 8 Q90 8 76 38Z" fill="#ff4c61" stroke="#ff8791" />
        <path d="M40 20l18-8 M46 29l18-8" stroke="#ffb3b9" strokeWidth="2" />
      </svg>
    )
  }

  if (type === 'capacitor') {
    return (
      <svg viewBox="0 0 120 70" className="part-svg">
        <path d="M28 35 H50 M70 35 H92 M60 20v30" stroke="#c3d0dc" strokeWidth="3" />
        <rect x="50" y="12" width="20" height="46" rx="3" fill="#347bce" stroke="#8fc6ff" />
      </svg>
    )
  }

  if (type === 'diode') {
    return (
      <svg viewBox="0 0 120 70" className="part-svg">
        <path d="M5 35H36 M84 35H115" stroke="#c3d0dc" strokeWidth="3" />
        <rect x="36" y="24" width="48" height="22" rx="4" fill="#222d3b" stroke="#9db5c8" />
        <path d="M72 24v22" stroke="#e4e8ee" strokeWidth="5" />
        <path d="M45 28l18 7-18 7Z" fill="#d7dfe7" />
      </svg>
    )
  }

  if (type === 'battery') {
    return (
      <svg viewBox="0 0 120 70" className="part-svg">
        <rect x="25" y="12" width="70" height="46" rx="5" fill="#334a61" stroke="#8fb8d6" />
        <rect x="37" y="8" width="12" height="6" fill="#d9d9d9" />
        <rect x="72" y="8" width="12" height="6" fill="#d9d9d9" />
        <text x="60" y="40" textAnchor="middle" fill="white" fontSize="13">
          PWR
        </text>
      </svg>
    )
  }

  return (
    <svg viewBox="0 0 120 70" className="part-svg">
      <rect x="24" y="12" width="72" height="46" rx="8" fill="#394b5e" stroke="#8ca6bc" />
      <circle cx="60" cy="35" r="12" fill="#172635" stroke="#b6c8d8" />
      <path d="M60 22v26 M47 35h26" stroke="#b6c8d8" strokeWidth="2" />
    </svg>
  )
}

let nextCircuitId = 5000
function genCircuitId() {
  nextCircuitId += 1
  return nextCircuitId
}

export function CircuitWorkspace({
  catalog,
  parts,
  setParts,
  wires,
  setWires,
  onLoadPreset,
  onGenerateCodeFromCircuit,
}: CircuitWorkspaceProps) {
  const [selected, setSelected] = useState<number | null>(null)
  const [wireMode, setWireMode] = useState(false)
  const [wireStart, setWireStart] = useState<WireEndpoint | null>(null)
  const [wireCursor, setWireCursor] = useState<{ x: number; y: number } | null>(null)
  const [wireColor, setWireColor] = useState('#e8a33d')
  const [selectedWire, setSelectedWire] = useState<number | null>(null)

  const [leftCollapsed, setLeftCollapsed] = useState(false)
  const [rightCollapsed, setRightCollapsed] = useState(false)
  const [search, setSearch] = useState('')
  const categories = useMemo(() => Array.from(new Set(catalog.map((c) => c.category))), [catalog])
  const [openCategories, setOpenCategories] = useState<string[]>([
    'Vi điều khiển',
    'Mạch mở rộng',
    'Cảm biến',
    'Hiển thị & Nhập liệu',
    'Đóng cắt & Chiếu sáng',
  ])
  const [dragging, setDragging] = useState<number | null>(null)
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 })
  const [zoom, setZoom] = useState(1)
  const [panStart, setPanStart] = useState<{
    x: number
    y: number
    left: number
    top: number
  } | null>(null)
  const [ercRun, setErcRun] = useState<{
    issues: ErcIssue[]
    checkedAt: string
    signature: string
  } | null>(null)
  const [ercFilter, setErcFilter] = useState<'all' | ErcSeverity>('all')
  const [ercSearch, setErcSearch] = useState('')

  const circuitSignature = useMemo(() => JSON.stringify({ parts, wires }), [parts, wires])
  const ercStale = ercRun !== null && ercRun.signature !== circuitSignature
  const ercIssues = ercRun?.issues ?? []
  const errorCount = ercIssues.filter((issue) => issue.severity === 'error').length
  const warnCount = ercIssues.filter((issue) => issue.severity === 'warning').length
  const infoCount = ercIssues.filter((issue) => issue.severity === 'info').length
  const ercStatus = !ercRun
    ? 'Chưa kiểm tra'
    : ercStale
      ? 'Cần chạy lại'
      : parts.length === 0
        ? 'Sơ đồ trống'
        : errorCount > 0
          ? 'Có lỗi'
          : warnCount > 0
            ? 'Cần xem lại'
            : 'Đạt'
  const ercStatusTone = !ercRun
    ? 'idle'
    : ercStale
      ? 'stale'
      : errorCount > 0
        ? 'error'
        : warnCount > 0
          ? 'warning'
          : 'ok'

  const runErc = () => {
    setErcRun({
      issues: runCircuitErc(catalog, parts, wires),
      checkedAt: new Date().toLocaleTimeString('vi-VN'),
      signature: circuitSignature,
    })
  }

  const focusErcIssue = (issue: ErcIssue) => {
    if (issue.partId !== undefined) {
      setSelected(issue.partId)
      setWireMode(false)
      setWireStart(null)
    }
    if (issue.wireId !== undefined) setSelectedWire(issue.wireId)
  }

  const normalizedErcSearch = ercSearch.trim().toLowerCase()
  const filteredErcIssues = ercIssues.filter((issue) => {
    if (ercFilter !== 'all' && issue.severity !== ercFilter) return false
    if (!normalizedErcSearch) return true
    return [
      issue.ruleId,
      issue.title,
      issue.detail,
      issue.cause,
      issue.partName,
      issue.pinLabel,
      issue.relatedPartName,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(normalizedErcSearch)
  })

  const addPart = (item: HardwareComponent) => {
    const id = genCircuitId()
    const newPart: PlacedPart = {
      id,
      type: item.type,
      name: item.name,
      model: item.model,
      x: 240 + (parts.length % 4) * 180,
      y: 90 + Math.floor(parts.length / 4) * 140,
      rotation: 0,
      pins: item.pins.length,
    }
    setParts((p) => [...p, newPart])
    setSelected(id)
  }

  const deleteSelected = () => {
    if (selected === null) return
    setParts((p) => p.filter((x) => x.id !== selected))
    setWires((w) => w.filter((x) => x.a.partId !== selected && x.b.partId !== selected))
    setSelected(null)
  }

  const rotateSelected = () => {
    if (selected === null) return
    setParts((p) =>
      p.map((part) =>
        part.id === selected
          ? { ...part, rotation: ((part.rotation || 0) + 90) % 360 }
          : part,
      ),
    )
  }

  const connectPoint = (point: WireEndpoint) => {
    if (!wireStart) {
      setWireStart(point)
      setWireCursor({ x: point.x, y: point.y })
      setSelectedWire(null)
    } else {
      if (wireStart.x !== point.x || wireStart.y !== point.y) {
        setWires((w) => [
          ...w,
          {
            id: Date.now() + Math.floor(Math.random() * 1000),
            a: wireStart,
            b: point,
            color: wireColor,
          },
        ])
      }
      setWireStart(null)
      setWireCursor(null)
    }
  }

  const startDrag = (e: React.PointerEvent<HTMLDivElement>, id: number) => {
    if (wireMode) return
    e.preventDefault()
    e.stopPropagation()
    const rect = e.currentTarget.getBoundingClientRect()
    setSelected(id)
    setDragging(id)
    setDragOffset({
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    })
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // Ignore pointer capture errors
    }
  }

  const handleMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragging === null) return
    const canvas = e.currentTarget.querySelector('.circuit-canvas')
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const x = (e.clientX - rect.left - dragOffset.x) / zoom
    const y = (e.clientY - rect.top - dragOffset.y) / zoom
    const dx = Math.max(0, x)
    const dy = Math.max(0, y)

    setParts((prevParts) => {
      const target = prevParts.find((item) => item.id === dragging)
      if (!target) return prevParts
      const deltaX = dx - target.x
      const deltaY = dy - target.y
      if (deltaX !== 0 || deltaY !== 0) {
        setWires((prevWires) =>
          prevWires.map((w) => ({
            ...w,
            a:
              w.a.partId === dragging
                ? { ...w.a, x: w.a.x + deltaX, y: w.a.y + deltaY }
                : w.a,
            b:
              w.b.partId === dragging
                ? { ...w.b, x: w.b.x + deltaX, y: w.b.y + deltaY }
                : w.b,
          })),
        )
      }
      return prevParts.map((item) =>
        item.id === dragging ? { ...item, x: dx, y: dy } : item,
      )
    })
  }

  const stopDrag = () => setDragging(null)

  const handlePanStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement
    if (target.closest('.placed-part') || target.closest('.placed-breadboard')) return
    if (!target.closest('.canvas-grid, .canvas-label, .wire-layer, .circuit-canvas')) return
    const wrapper = e.currentTarget
    setPanStart({
      x: e.clientX,
      y: e.clientY,
      left: wrapper.scrollLeft,
      top: wrapper.scrollTop,
    })
    wrapper.setPointerCapture(e.pointerId)
    e.preventDefault()
  }

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (panStart) {
      e.preventDefault()
      e.currentTarget.scrollLeft = panStart.left - (e.clientX - panStart.x)
      e.currentTarget.scrollTop = panStart.top - (e.clientY - panStart.y)
      return
    }
    if (wireStart) {
      const canvas = document.querySelector('.circuit-canvas') as HTMLElement | null
      if (canvas) {
        const rect = canvas.getBoundingClientRect()
        setWireCursor({
          x: (e.clientX - rect.left) / zoom,
          y: (e.clientY - rect.top) / zoom,
        })
      }
    }
    handleMove(e)
  }

  const handlePanEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    setPanStart(null)
    stopDrag()
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }

  const handleWheelZoom = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      const wrapper = e.currentTarget
      const oldZoom = zoom
      const step = e.deltaY < 0 ? 0.1 : -0.1
      const newZoom = Math.min(2, Math.max(0.5, +(oldZoom + step).toFixed(2)))
      if (newZoom === oldZoom) return
      const rect = wrapper.getBoundingClientRect()
      const mouseX = e.clientX - rect.left
      const mouseY = e.clientY - rect.top
      setZoom(newZoom)
      requestAnimationFrame(() => {
        wrapper.scrollLeft = (wrapper.scrollLeft + mouseX) * (newZoom / oldZoom) - mouseX
        wrapper.scrollTop = (wrapper.scrollTop + mouseY) * (newZoom / oldZoom) - mouseY
      })
    }
  }

  const saveSchematic = () => {
    const blob = new Blob([JSON.stringify({ parts, wires }, null, 2)], {
      type: 'application/json',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'vuon-hoa-cuc-schematic.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  const openSchematic = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result))
        if (Array.isArray(data.parts) && Array.isArray(data.wires)) {
          setParts(data.parts)
          setWires(data.wires)
        }
      } catch {
        // Ignore invalid schematic file
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  const filtered = catalog.filter(
    (item) =>
      item.name.toLowerCase().includes(search.toLowerCase()) ||
      item.model.toLowerCase().includes(search.toLowerCase()),
  )

  const selectedPart = selected !== null ? parts.find((p) => p.id === selected) : undefined
  const selectedCompDef = selectedPart ? findComponentByType(catalog, selectedPart.type) : undefined

  return (
    <div
      className={`circuit-main-layout ${leftCollapsed ? 'left-small' : ''} ${rightCollapsed ? 'right-small' : ''}`}
    >
      {/* Left Component Palette */}
      <aside className={`library-panel ${leftCollapsed ? 'collapsed' : ''}`}>
        <div className="panel-title">
          {!leftCollapsed && (
            <div>
              <small>COMPONENTS</small>
              <h3>Linh kiện sơ đồ</h3>
            </div>
          )}
          <button className="collapse-btn" onClick={() => setLeftCollapsed(!leftCollapsed)}>
            {leftCollapsed ? '›' : '‹'}
          </button>
        </div>

        {!leftCollapsed && (
          <>
            <input
              className="search-box"
              placeholder="Tìm linh kiện / model..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {categories.map((category) => {
              const items = filtered.filter((x) => x.category === category)
              if (items.length === 0) return null
              return (
                <section className="category" key={category}>
                  <button
                    className="category-heading"
                    onClick={() =>
                      setOpenCategories((c) =>
                        c.includes(category) ? c.filter((x) => x !== category) : [...c, category],
                      )
                    }
                  >
                    <span>
                      {openCategories.includes(category) ? '⌄' : '›'} {category}
                    </span>
                    <small>{items.length}</small>
                  </button>
                  {openCategories.includes(category) &&
                    items.map((item) => (
                      <button
                        className="component-card"
                        key={item.id}
                        onClick={() => addPart(item)}
                      >
                        <PartGraphic type={item.type} comp={item} />
                        <span>
                          {item.name}
                          <br />
                          <em className="mini-model">{item.model}</em>
                        </span>
                        <small>＋</small>
                      </button>
                    ))}
                </section>
              )
            })}
          </>
        )}
      </aside>

      {/* Center Canvas */}
      <div className="editor">
        <div className="editor-toolbar">
          <div className="tools">
            <button
              className={!wireMode ? 'tool-active' : ''}
              onClick={() => {
                setWireMode(false)
                setWireStart(null)
              }}
            >
              ↖ Chọn / Kéo
            </button>
            <button
              className={wireMode ? 'tool-active' : ''}
              onClick={() => {
                setWireMode(!wireMode)
                setWireStart(null)
              }}
            >
              〰 Nối dây
            </button>
            <label className="wire-color-control" title="Màu dây">
              Màu
              <input
                type="color"
                value={wireColor}
                onChange={(e) => {
                  const color = e.target.value
                  setWireColor(color)
                  if (selectedWire !== null) {
                    setWires((w) =>
                      w.map((wire) => (wire.id === selectedWire ? { ...wire, color } : wire)),
                    )
                  }
                }}
              />
            </label>
            <button onClick={rotateSelected} disabled={selected === null}>
              <RotateCw size={12} /> Xoay 90°
            </button>
            <button
              onClick={() => {
                if (selectedWire !== null) {
                  setWires((w) => w.filter((wire) => wire.id !== selectedWire))
                  setSelectedWire(null)
                } else {
                  setWires([])
                }
              }}
            >
              {selectedWire !== null ? 'Xóa dây chọn' : 'Xóa hết dây'}
            </button>
            <button onClick={deleteSelected} disabled={selected === null}>
              ⌫ Xóa linh kiện
            </button>
          </div>

          <div className="tools">
            <button className="primary-btn" onClick={onLoadPreset}>
              Nạp sơ đồ Hoa Cúc
            </button>
            <button
              className={ercStale ? 'btn-warn' : ''}
              onClick={runErc}
              title="Chạy ERC trên đúng state parts/wires hiện tại"
            >
              <ShieldCheck size={12} />{' '}
              {ercRun
                ? ercStale
                  ? 'Chạy lại ERC'
                  : `Kiểm tra lại (${errorCount} lỗi)`
                : 'Kiểm tra mạch'}
            </button>
            <button onClick={onGenerateCodeFromCircuit}>Sinh code ESP32</button>
            <button onClick={saveSchematic}>
              <Download size={12} /> Lưu
            </button>
            <label className="tool-file-btn">
              <Upload size={12} /> Mở
              <input type="file" accept=".json" onChange={openSchematic} hidden />
            </label>
          </div>
        </div>

        <div
          className={panStart ? 'canvas-scroll panning' : 'canvas-scroll'}
          onWheel={handleWheelZoom}
          onPointerDown={handlePanStart}
          onPointerMove={handleCanvasPointerMove}
          onPointerUp={handlePanEnd}
          onPointerCancel={handlePanEnd}
        >
          <div className="zoom-stage" style={{ width: 1800 * zoom, height: 1200 * zoom }}>
            <div
              className="circuit-canvas"
              style={{
                width: 1800,
                height: 1200,
                transform: `scale(${zoom})`,
                transformOrigin: 'top left',
              }}
            >
              <div className="canvas-grid" />
              <div className="canvas-label">
                CIRCUIT WORKSPACE · {wireMode ? 'WIRE MODE' : 'SELECT MODE'} · ZOOM {Math.round(zoom * 100)}%
              </div>

              <svg className="wire-layer" width="1800" height="1200">
                {wires.map((wire) => (
                  <g
                    key={wire.id}
                    className={selectedWire === wire.id ? 'wire-selected' : ''}
                    onClick={(e) => {
                      e.stopPropagation()
                      setSelectedWire(wire.id)
                      setWireColor(wire.color || '#e8a33d')
                    }}
                    style={{ cursor: 'pointer', pointerEvents: 'auto' }}
                  >
                    <line
                      x1={wire.a.x}
                      y1={wire.a.y}
                      x2={wire.b.x}
                      y2={wire.b.y}
                      stroke="transparent"
                      strokeWidth="14"
                      strokeLinecap="butt"
                      pointerEvents="stroke"
                    />
                    <line
                      x1={wire.a.x}
                      y1={wire.a.y}
                      x2={wire.b.x}
                      y2={wire.b.y}
                      stroke={wire.color || '#e8a33d'}
                      strokeWidth={selectedWire === wire.id ? 5 : 3}
                      strokeLinecap="butt"
                      pointerEvents="stroke"
                    />
                  </g>
                ))}
                {wireStart && wireCursor && (
                  <line
                    x1={wireStart.x}
                    y1={wireStart.y}
                    x2={wireCursor.x}
                    y2={wireCursor.y}
                    stroke={wireColor}
                    strokeWidth="3"
                    strokeDasharray="7 5"
                    strokeLinecap="butt"
                    pointerEvents="none"
                  />
                )}
              </svg>

              {/* Breadboard Parts (Preserved from original PDUAV-LAB) */}
              {parts
                .filter((part) => part.type === 'breadboard')
                .map((part) => (
                  <div
                    className="breadboard placed-breadboard"
                    key={part.id}
                    style={{ left: part.x, top: part.y }}
                    onPointerDown={(e) => startDrag(e, part.id)}
                    onClick={() => setSelected(part.id)}
                  >
                    <div className="breadboard-name">BREADBOARD</div>
                    <div className="power-rails">
                      <div className="rail red-rail">＋</div>
                      <div className="rail blue-rail">−</div>
                    </div>
                    <div className="board-holes">
                      {Array.from({ length: 30 }, (_, col) => (
                        <div className="hole-column" key={col}>
                          {Array.from({ length: 5 }, (_, row) => (
                            <button
                              className="hole"
                              key={row}
                              title={`Lỗ ${col + 1}-${row + 1}`}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation()
                                connectPoint({
                                  x: part.x + 110 + col * 12,
                                  y: part.y + 85 + row * 10,
                                  partId: part.id,
                                  pinLabel: `BB(${col + 1},${row + 1})`,
                                })
                              }}
                            />
                          ))}
                        </div>
                      ))}
                    </div>
                    <div className="board-center-gap" />
                    <div className="board-holes lower-holes">
                      {Array.from({ length: 30 }, (_, col) => (
                        <div className="hole-column" key={col}>
                          {Array.from({ length: 5 }, (_, row) => (
                            <button
                              className="hole"
                              key={row}
                              title={`Lỗ ${col + 1}-${row + 6}`}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation()
                                connectPoint({
                                  x: part.x + 110 + col * 12,
                                  y: part.y + 145 + row * 10,
                                  partId: part.id,
                                  pinLabel: `BB(${col + 1},${row + 6})`,
                                })
                              }}
                            />
                          ))}
                        </div>
                      ))}
                    </div>
                    <div className="breadboard-footer">30 CỘT · 5 + 5 HÀNG · BUS NGUỒN</div>
                  </div>
                ))}

              {/* Component Parts */}
              {parts
                .filter((part) => part.type !== 'breadboard')
                .map((part) => {
                  const comp = findComponentByType(catalog, part.type)
                  const { width, height } = getPartSize(catalog, part)
                  return (
                    <div
                      key={part.id}
                      className={`placed-part placed-module ${selected === part.id ? 'selected' : ''}`}
                      style={{
                        left: part.x,
                        top: part.y,
                        width,
                        height,
                      }}
                      onPointerDown={(e) => startDrag(e, part.id)}
                      onClick={() => setSelected(part.id)}
                    >
                      <div
                        className="placed-module-body"
                        style={{
                          transform: `rotate(${part.rotation || 0}deg)`,
                        }}
                      >
                        <div className="placed-graphic-box">
                          <PartGraphic type={part.type} comp={comp} />
                        </div>
                        <div className="placed-label">
                          {part.name}
                          {comp?.model ? <small> · {comp.model.split(' ')[0]}</small> : null}
                        </div>
                      </div>

                      {comp?.pins.map((pin) => {
                        const pos = getPinAbsolutePosition(catalog, part, pin)
                        const relX = pos.x - part.x
                        const relY = pos.y - part.y
                        return (
                          <button
                            key={pin.id}
                            className={`pin pin-role-${pin.role}`}
                            style={{ left: relX - 6, top: relY - 6 }}
                            title={`${pin.label} (${pin.voltage})`}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation()
                              connectPoint({
                                x: pos.x,
                                y: pos.y,
                                partId: part.id,
                                pinId: pin.id,
                                pinLabel: pin.label,
                              })
                            }}
                          >
                            <span className="pin-tag">{pin.label}</span>
                          </button>
                        )
                      })}
                    </div>
                  )
                })}
            </div>
          </div>
        </div>
      </div>

      {/* Right Inspector & ERC */}
      <aside className={`properties-panel ${rightCollapsed ? 'collapsed' : ''}`}>
        <div className="panel-title">
          {!rightCollapsed && (
            <div>
              <small>INSPECTOR & ERC</small>
              <h3>Thuộc tính & Kiểm lỗi</h3>
            </div>
          )}
          <button className="collapse-btn" onClick={() => setRightCollapsed(!rightCollapsed)}>
            {rightCollapsed ? '‹' : '›'}
          </button>
        </div>

        {!rightCollapsed && (
          <div className="property-content">
            {selectedPart ? (
              <>
                <h4>{selectedPart.name}</h4>
                <p className="mono">{selectedCompDef?.model || selectedPart.type}</p>
                <div className="property-row">
                  <span>Điện áp</span>
                  <strong>{selectedCompDef?.voltage || '-'}</strong>
                </div>
                <div className="property-row">
                  <span>Số chân</span>
                  <strong>{selectedCompDef?.pins.length || selectedPart.pins}</strong>
                </div>
                <div className="property-row">
                  <span>Tọa độ / Góc</span>
                  <strong className="mono">
                    {Math.round(selectedPart.x)}, {Math.round(selectedPart.y)} · {selectedPart.rotation || 0}°
                  </strong>
                </div>
                {selectedCompDef?.pins && selectedCompDef.pins.length > 0 && (
                  <div className="pin-badge-list">
                    {selectedCompDef.pins.map((pin) => (
                      <span key={pin.id} className="pin-mini-badge">
                        {pin.label} ({pin.voltage})
                      </span>
                    ))}
                  </div>
                )}
                <div className="row-gap">
                  <button className="btn-secondary" onClick={rotateSelected}>
                    Xoay 90°
                  </button>
                  <button className="danger-btn" onClick={deleteSelected}>
                    Xóa linh kiện
                  </button>
                </div>
              </>
            ) : (
              <>
                <h4>Tổng quan sơ đồ</h4>
                <div className="property-row">
                  <span>Linh kiện</span>
                  <strong>{parts.length}</strong>
                </div>
                <div className="property-row">
                  <span>Dây nối</span>
                  <strong>{wires.length}</strong>
                </div>
                <div className="property-row">
                  <span>Kiểm tra ERC</span>
                  <strong>
                    {ercRun ? `${ercRun.checkedAt} · ${ercStatus}` : 'Chưa kiểm tra'}
                  </strong>
                </div>
              </>
            )}

            <hr className="panel-sep" />
            <div className="row-between erc-panel-head">
              <h4>Kiểm tra mạch (ERC)</h4>
              <span className={`erc-status erc-status-${ercStatusTone}`}>{ercStatus}</span>
            </div>

            <button className="primary-btn erc-run-btn" onClick={runErc}>
              <ShieldCheck size={13} />{' '}
              {!ercRun
                ? 'Kiểm tra mạch'
                : ercStale
                  ? 'Chạy lại trên sơ đồ hiện tại'
                  : 'Kiểm tra lại'}
            </button>

            {!ercRun ? (
              <p className="muted-sub erc-hint">
                ERC chỉ chạy khi bạn nhấn nút. Kết quả dùng đúng parts/wires hiện tại
                và sẽ được đánh dấu cũ nếu sơ đồ thay đổi.
              </p>
            ) : (
              <>
                <div className="erc-summary">
                  <span className="erc-count erc-count-error">{errorCount} lỗi</span>
                  <span className="erc-count erc-count-warning">{warnCount} cảnh báo</span>
                  <span className="erc-count erc-count-info">{infoCount} thông tin</span>
                </div>

                {ercStale && (
                  <div className="erc-stale">
                    <AlertTriangle size={13} />
                    <span>Sơ đồ đã thay đổi sau lần kiểm tra này.</span>
                    <button onClick={runErc}>Chạy lại</button>
                  </div>
                )}

                <input
                  className="search-box erc-search"
                  placeholder="Tìm mã lỗi, linh kiện, chân..."
                  value={ercSearch}
                  onChange={(e) => setErcSearch(e.target.value)}
                />

                <div className="erc-filters" role="group" aria-label="Lọc mức độ ERC">
                  {(
                    [
                      ['all', 'Tất cả', ercIssues.length],
                      ['error', 'Lỗi', errorCount],
                      ['warning', 'Cảnh báo', warnCount],
                      ['info', 'Thông tin', infoCount],
                    ] as const
                  ).map(([value, label, count]) => (
                    <button
                      key={value}
                      className={ercFilter === value ? 'active' : ''}
                      onClick={() => setErcFilter(value)}
                    >
                      {label} {count}
                    </button>
                  ))}
                </div>

                <div className="erc-list">
                  {filteredErcIssues.map((issue) => {
                    const focused = issue.partId !== undefined && selected === issue.partId
                    return (
                      <button
                        type="button"
                        key={issue.id}
                        className={`erc-item erc-${issue.severity} ${focused ? 'erc-focused' : ''}`}
                        onClick={() => focusErcIssue(issue)}
                        title="Chọn linh kiện/dây liên quan trên sơ đồ"
                      >
                        <span className="erc-title">
                          {issue.severity === 'error' ? (
                            <AlertCircle size={14} />
                          ) : issue.severity === 'warning' ? (
                            <AlertTriangle size={14} />
                          ) : issue.resolved ? (
                            <CheckCircle2 size={14} />
                          ) : (
                            <Info size={14} />
                          )}
                          <span className="erc-rule">{issue.ruleId}</span>
                          <strong>{issue.title}</strong>
                        </span>
                        <span className="erc-detail">{issue.detail}</span>
                        {(issue.partName ||
                          issue.pinLabel ||
                          issue.wireId !== undefined) && (
                          <span className="erc-meta">
                            {issue.partName ? `LK: ${issue.partName}` : ''}
                            {issue.pinLabel ? ` · Chân: ${issue.pinLabel}` : ''}
                            {issue.wireId !== undefined ? ` · Dây #${issue.wireId}` : ''}
                            {issue.relatedPartName
                              ? ` · Liên quan: ${issue.relatedPartName}`
                              : ''}
                          </span>
                        )}
                        {issue.cause && issue.severity !== 'info' && (
                          <span className="erc-cause">
                            <b>Nguyên nhân:</b> {issue.cause}
                          </span>
                        )}
                        {issue.suggestedChecks.length > 0 && issue.severity !== 'info' && (
                          <span className="erc-checks">
                            <b>Kiểm tra:</b> {issue.suggestedChecks.join(' · ')}
                          </span>
                        )}
                        <span className="erc-resolution">
                          {issue.resolved
                            ? 'Đã đạt kiểm tra'
                            : issue.undetermined
                              ? 'Chưa thể xác minh'
                              : 'Chưa xử lý'}
                        </span>
                      </button>
                    )
                  })}
                  {filteredErcIssues.length === 0 && (
                    <p className="muted-sub erc-hint">
                      Không có kết quả phù hợp bộ lọc/tìm kiếm hiện tại.
                    </p>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </aside>
    </div>
  )
}
