import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  Dispatch,
  DragEvent as ReactDragEvent,
  PointerEvent as ReactPointerEvent,
  SetStateAction,
} from 'react'
import * as THREE from 'three'
import {
  AlertCircle,
  AlertTriangle,
  AlignHorizontalJustifyCenter,
  Box,
  Cable,
  Camera,
  CheckCircle2,
  CircleDot,
  Code2,
  Copy,
  Crosshair,
  Eye,
  FilePlus2,
  FolderOpen,
  Grid3X3,
  Info,
  Layers,
  Link2,
  MousePointer2,
  Move3D,
  Palette,
  Pause,
  Play,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Undo2,
  XCircle,
} from 'lucide-react'
import { AutoCircuitModal } from './AutoCircuitModal'
import type {
  HardwareComponent,
  Part3DTransform,
  PinRole,
  PlacedPart,
  ProjectBundle,
  SimulationState,
  Wire,
  WireDisplayStyle,
} from '../types/lab'
import { runCircuitErc } from '../engine/erc'
import type {
  PinAnchorConfidence,
  PinAnchorSource,
} from '../engine/threeModelTypes'
import {
  BUILDER_PIN_CATEGORY_COLOR,
  BUILDER_PIN_CATEGORY_LABEL,
  BUILDER_WIRE_COLORS,
  DEFAULT_BUILDER_WIRE_COLOR,
  applyBuilderTransformToPart,
  createBuilderPlacedPart,
  createBuilderWire,
  createBuilderWireEndpoint,
  findBuilderCatalogComponent as findCatalogComponent,
  findFreeBuilderPlacement,
  getBuilderPinCategory,
  getNextBuilderPartId,
  getNextBuilderWireId,
  hasBuilderWireBetween,
  isSameBuilderPin,
  snapBuilderPoint,
  type BuilderPinCategory,
} from '../engine/threeBuilderUtils'
import { ThreeCircuitScene } from '../engine/threeCircuitScene'
import {
  buildComponentModel,
  getComponentModelInfo,
  isPlaceholderModel,
} from '../engine/threeRegistry'
import {
  normalizePart3DTransform,
  resolvePart3DTransform,
} from '../engine/threeSceneMath'
import './threeBuilder.css'

interface CircuitBuilder3DProps {
  sim: SimulationState
  projectName: string
  catalog: HardwareComponent[]
  parts: PlacedPart[]
  setParts: Dispatch<SetStateAction<PlacedPart[]>>
  wires: Wire[]
  setWires: Dispatch<SetStateAction<Wire[]>>
  onNewProject: () => void
  onSaveProject: () => void
  onLoadProjectBundle: (bundle: ProjectBundle) => void
  onLoadPreset: () => void
  onToggleRun: () => void
  onGenerateCodeFromCircuit: () => void
}

const BUILDER_CATEGORIES = [
  'Vi điều khiển',
  'Board phát triển',
  'Module cảm biến',
  'Module đầu ra',
  'Hiển thị',
  'Nguồn điện',
  'Công tắc và nút nhấn',
  'Linh kiện điện tử cơ bản',
  'Module giao tiếp',
] as const

function mapComponentToBuilderCategory(component: HardwareComponent): string {
  const t = component.type
  if (t === 'vietduino_esp32' || t === 'arduino' || t === 'esp32' || t === 'stm32') {
    return 'Vi điều khiển'
  }
  if (t === 'mke_b03' || t === 'breadboard') return 'Board phát triển'
  if (t === 'bh1750' || t === 'mke_s02' || t === 'mke_m09' || t === 'sensor') {
    return 'Module cảm biến'
  }
  if (t === 'mke_m01' || t === 'mke_m05' || t === 'led') return 'Module đầu ra'
  if (t === 'lcd2004_i2c') return 'Hiển thị'
  if (t === 'battery') return 'Nguồn điện'
  if (t === 'keypad4x4' || t === 'button' || t === 'switch') return 'Công tắc và nút nhấn'
  if (t === 'resistor' || t === 'capacitor' || t === 'diode' || t === 'pot') {
    return 'Linh kiện điện tử cơ bản'
  }
  if (component.category === 'Cảm biến') return 'Module cảm biến'
  if (component.category === 'Hiển thị & Nhập liệu') return 'Hiển thị'
  if (component.category === 'Đóng cắt & Chiếu sáng') return 'Module đầu ra'
  if (component.category === 'Nguồn') return 'Nguồn điện'
  return 'Module giao tiếp'
}

interface HistorySnapshot {
  parts: PlacedPart[]
  wires: Wire[]
}

function cloneSnapshot(parts: PlacedPart[], wires: Wire[]): HistorySnapshot {
  return {
    parts: parts.map((p) => ({ ...p, pos3d: p.pos3d ? { ...p.pos3d } : undefined })),
    wires: wires.map((w) => ({
      ...w,
      a: { ...w.a },
      b: { ...w.b },
      bends: w.bends?.map((b) => ({ ...b })),
    })),
  }
}

type BuilderTool = 'select' | 'move' | 'rotate' | 'wire'

interface PinMarkerData {
  partId: number
  pinId: string
  label: string
  role: PinRole
  category: BuilderPinCategory
  confidence: PinAnchorConfidence
  source: PinAnchorSource
  note?: string
}

interface SelectedPinRow {
  pin: HardwareComponent['pins'][number]
  category: BuilderPinCategory
  confidence: PinAnchorConfidence
  source?: PinAnchorSource
  note?: string
}

type SceneHit =
  | { kind: 'pin'; data: PinMarkerData }
  | { kind: 'wire'; wireId: number }
  | { kind: 'part'; partId: number }
  | null

interface BuilderInteraction {
  mode: 'orbit' | 'pan' | 'part' | 'rotate' | null
  pointerId?: number
  partId?: number
  lastX: number
  lastY: number
  moved: boolean
  grabOffsetX: number
  grabOffsetZ: number
  startRotation: number
  rotationAccumulator: number
  keepSelection: boolean
  groupStartPositions?: Map<number, { x: number; z: number }>
  dragOriginX?: number
  dragOriginZ?: number
}

type DisposableObject = THREE.Object3D & {
  geometry?: THREE.BufferGeometry
  material?: THREE.Material | THREE.Material[]
}

const TABLE_WIDTH = 20
const TABLE_DEPTH = 14
const TABLE_Y = 0.12
const GRID_STEP = 0.5
const ROTATE_STEP = 45
const SNAP_ROTATE_STEP = 15
const DRAG_MIME = 'application/x-pduav-catalog-type'

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((object) => {
    const disposable = object as DisposableObject
    disposable.geometry?.dispose()
    const materials = Array.isArray(disposable.material)
      ? disposable.material
      : disposable.material
        ? [disposable.material]
        : []
    for (const material of materials) {
      const withMap = material as THREE.Material & { map?: THREE.Texture | null }
      withMap.map?.dispose()
      material.dispose()
    }
  })
}

function clearGroup(group: THREE.Group): void {
  for (const child of [...group.children]) {
    child.removeFromParent()
    disposeObject3D(child)
  }
}

function getReferenceImage(component: HardwareComponent): string | undefined {
  const images = component.images
  return (
    images.front ??
    images.angle ??
    images.renderAngle ??
    images.assembly ??
    images.renderBoth ??
    images.back ??
    images.pinout
  )
}

function transformsEqual(a: Part3DTransform, b: Part3DTransform): boolean {
  const epsilon = 1e-5
  return (
    Math.abs(a.x - b.x) < epsilon &&
    Math.abs(a.y - b.y) < epsilon &&
    Math.abs(a.z - b.z) < epsilon &&
    Math.abs((a.rotationX ?? 0) - (b.rotationX ?? 0)) < epsilon &&
    Math.abs((a.rotationY ?? 0) - (b.rotationY ?? 0)) < epsilon &&
    Math.abs((a.rotationZ ?? 0) - (b.rotationZ ?? 0)) < epsilon
  )
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

function capturePointer(element: HTMLElement, pointerId: number): void {
  try {
    element.setPointerCapture(pointerId)
  } catch {
    // Synthetic/expired pointer events have no active pointer to capture.
  }
}

export function CircuitBuilder3D({
  sim,
  projectName,
  catalog,
  parts,
  setParts,
  wires,
  setWires,
  onNewProject,
  onSaveProject,
  onLoadProjectBundle,
  onLoadPreset,
  onToggleRun,
  onGenerateCodeFromCircuit,
}: CircuitBuilder3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const circuitRef = useRef<ThreeCircuitScene | null>(null)
  const pinsRootRef = useRef<THREE.Group | null>(null)
  const selectionHelperRef = useRef<THREE.BoxHelper | null>(null)
  const wireSelectionHelperRef = useRef<THREE.BoxHelper | null>(null)
  const wirePreviewRef = useRef<THREE.Mesh | null>(null)
  const ghostRef = useRef<THREE.Group | null>(null)

  const dirtyRef = useRef(true)
  const partsRef = useRef(parts)
  const wiresRef = useRef(wires)
  const catalogRef = useRef(catalog)
  const selectedRef = useRef<number | null>(null)
  const selectedIdsRef = useRef<number[]>([])
  const selectedWireRef = useRef<number | null>(null)
  const pendingPinRef = useRef<PinMarkerData | null>(null)
  const wireColorRef = useRef(DEFAULT_BUILDER_WIRE_COLOR)
  const wireStyleRef = useRef<WireDisplayStyle>('curve3d')
  const wireArchRef = useRef<number>(0.75)
  const toolRef = useRef<BuilderTool>('select')
  const snapRef = useRef(true)
  const showPinsRef = useRef(false)
  const dragTypeRef = useRef<string | null>(null)
  const historyRef = useRef<{ past: HistorySnapshot[]; future: HistorySnapshot[] }>({
    past: [],
    future: [],
  })

  const orbitRef = useRef({
    theta: 0.72,
    phi: 0.92,
    radius: 13.5,
    targetX: 0,
    targetY: 0.45,
    targetZ: 0,
  })

  const interactionRef = useRef<BuilderInteraction>({
    mode: null,
    partId: undefined,
    lastX: 0,
    lastY: 0,
    moved: false,
    grabOffsetX: 0,
    grabOffsetZ: 0,
    startRotation: 0,
    rotationAccumulator: 0,
    keepSelection: false,
  })

  const [tool, setTool] = useState<BuilderTool>('select')
  const [snapEnabled, setSnapEnabled] = useState(true)
  const [showAllPins, setShowAllPins] = useState(false)
  const [selectedPartId, setSelectedPartId] = useState<number | null>(null)
  const [selectedPartIds, setSelectedPartIds] = useState<number[]>([])
  const [selectedWireId, setSelectedWireId] = useState<number | null>(null)
  const [selectedPinRows, setSelectedPinRows] = useState<SelectedPinRow[]>([])
  const [pendingPin, setPendingPin] = useState<PinMarkerData | null>(null)
  const [wireColor, setWireColor] = useState(DEFAULT_BUILDER_WIRE_COLOR)
  const [wireStyle, setWireStyle] = useState<WireDisplayStyle>('curve3d')
  const [wireArchHeight, setWireArchHeight] = useState<number>(0.75)
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL')
  const [showErcDrawer, setShowErcDrawer] = useState<boolean>(false)
  const [showAutoDesign, setShowAutoDesign] = useState<boolean>(false)
  const [leftCollapsed, setLeftCollapsed] = useState(false)
  const [rightCollapsed, setRightCollapsed] = useState(false)
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  const [hoveredPin, setHoveredPin] = useState<{
    x: number
    y: number
    data: PinMarkerData
  } | null>(null)
  const [notice, setNotice] = useState('')

  const ercIssues = useMemo(
    () => runCircuitErc(catalog, parts, wires),
    [catalog, parts, wires],
  )
  const ercErrorCount = useMemo(
    () => ercIssues.filter((issue) => issue.severity === 'error').length,
    [ercIssues],
  )
  const ercWarnCount = useMemo(
    () => ercIssues.filter((issue) => issue.severity === 'warning').length,
    [ercIssues],
  )

  const pushHistory = useCallback(() => {
    const snap = cloneSnapshot(partsRef.current, wiresRef.current)
    historyRef.current.past = [...historyRef.current.past.slice(-39), snap]
    historyRef.current.future = []
    setCanUndo(true)
    setCanRedo(false)
  }, [])

  const undo = useCallback(() => {
    const prev = historyRef.current.past.pop()
    if (!prev) return
    historyRef.current.future.push(cloneSnapshot(partsRef.current, wiresRef.current))
    partsRef.current = prev.parts
    wiresRef.current = prev.wires
    setParts(prev.parts)
    setWires(prev.wires)
    setCanUndo(historyRef.current.past.length > 0)
    setCanRedo(true)
    setNotice('Đã hoàn tác (Undo)')
  }, [setParts, setWires])

  const redo = useCallback(() => {
    const next = historyRef.current.future.pop()
    if (!next) return
    historyRef.current.past.push(cloneSnapshot(partsRef.current, wiresRef.current))
    partsRef.current = next.parts
    wiresRef.current = next.wires
    setParts(next.parts)
    setWires(next.wires)
    setCanUndo(true)
    setCanRedo(historyRef.current.future.length > 0)
    setNotice('Đã làm lại (Redo)')
  }, [setParts, setWires])

  const markDirty = useCallback(() => {
    dirtyRef.current = true
  }, [])

  const pointerToTable = useCallback((clientX: number, clientY: number): THREE.Vector3 | null => {
    const container = mountRef.current
    const camera = cameraRef.current
    if (!container || !camera) return null

    const rect = container.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return null

    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    )
    camera.updateMatrixWorld()
    const raycaster = new THREE.Raycaster()
    raycaster.setFromCamera(ndc, camera)
    const tablePlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -TABLE_Y)
    const hit = new THREE.Vector3()
    return raycaster.ray.intersectPlane(tablePlane, hit) ? hit : null
  }, [])

  const refreshSelectionHelper = useCallback(() => {
    const scene = sceneRef.current
    const circuit = circuitRef.current
    if (!scene || !circuit) return

    const previous = selectionHelperRef.current
    if (previous) {
      previous.removeFromParent()
      previous.geometry.dispose()
      previous.material.dispose()
      selectionHelperRef.current = null
    }

    const partId = selectedRef.current
    const object = partId === null ? null : circuit.getPartObject(partId)
    if (!object) {
      markDirty()
      return
    }

    const helper = new THREE.BoxHelper(object, new THREE.Color('#38bdf8'))
    helper.material.depthTest = false
    helper.renderOrder = 998
    scene.add(helper)
    selectionHelperRef.current = helper
    markDirty()
  }, [markDirty])

  const refreshWireSelectionHelper = useCallback(() => {
    const scene = sceneRef.current
    const circuit = circuitRef.current
    if (!scene || !circuit) return

    const previous = wireSelectionHelperRef.current
    if (previous) {
      previous.removeFromParent()
      previous.geometry.dispose()
      previous.material.dispose()
      wireSelectionHelperRef.current = null
    }

    const wireId = selectedWireRef.current
    const mesh = wireId === null ? null : circuit.getWireMesh(wireId)
    if (!mesh) {
      markDirty()
      return
    }

    const helper = new THREE.BoxHelper(mesh, new THREE.Color('#22d3ee'))
    helper.material.depthTest = false
    helper.renderOrder = 997
    scene.add(helper)
    wireSelectionHelperRef.current = helper
    markDirty()
  }, [markDirty])

  const rebuildPinMarkers = useCallback(() => {
    const root = pinsRootRef.current
    const circuit = circuitRef.current
    if (!root || !circuit) return

    clearGroup(root)
    const partId = selectedRef.current
    const wireMode = toolRef.current === 'wire'
    const pending = pendingPinRef.current
    if (partId === null && !showPinsRef.current && !wireMode) {
      markDirty()
      return
    }

    for (const id of circuit.getPartIds()) {
      if (!showPinsRef.current && !wireMode && id !== partId) continue
      const entry = circuit.getPartEntry(id)
      if (!entry) continue
      const component = findCatalogComponent(catalogRef.current, entry.part.type)
      if (!component) continue

      for (const pin of component.pins) {
        const pinAnchor = circuit.getPinAnchor(id, pin.id)
        if (!pinAnchor) continue

        const category = getBuilderPinCategory(pin.role)
        const isPending =
          pending !== null && pending.partId === id && pending.pinId === pin.id
        const marker = new THREE.Mesh(
          new THREE.SphereGeometry(isPending ? 0.16 : wireMode ? 0.115 : 0.1, 14, 10),
          new THREE.MeshBasicMaterial({
            color: isPending
              ? wireColorRef.current
              : BUILDER_PIN_CATEGORY_COLOR[category],
            depthTest: false,
            transparent: true,
            opacity: isPending ? 1 : 0.95,
          }),
        )
        marker.position.copy(pinAnchor.worldPosition)
        marker.renderOrder = isPending ? 1001 : 999
        marker.userData.pduavPin = {
          partId: id,
          pinId: pin.id,
          label: pin.label,
          role: pin.role,
          category,
          confidence: pinAnchor.anchor.confidence,
          source: pinAnchor.anchor.source,
          note: pinAnchor.anchor.note,
        } satisfies PinMarkerData
        root.add(marker)
      }
    }
    markDirty()
  }, [markDirty])

  const refreshVisuals = useCallback(() => {
    refreshSelectionHelper()
    refreshWireSelectionHelper()
    rebuildPinMarkers()
  }, [refreshSelectionHelper, refreshWireSelectionHelper, rebuildPinMarkers])

  const selectPart = useCallback(
    (partId: number | null, additive = false) => {
      let nextIds: number[]
      if (partId === null) {
        nextIds = []
      } else if (additive) {
        nextIds = selectedIdsRef.current.includes(partId)
          ? selectedIdsRef.current.filter((id) => id !== partId)
          : [...selectedIdsRef.current, partId]
      } else {
        nextIds = [partId]
      }

      const primaryId = nextIds.length > 0 ? nextIds[nextIds.length - 1] : null
      selectedIdsRef.current = nextIds
      setSelectedPartIds(nextIds)
      selectedRef.current = primaryId
      setSelectedPartId(primaryId)

      if (primaryId !== null) {
        selectedWireRef.current = null
        setSelectedWireId(null)
      }

      const circuit = circuitRef.current
      const entry = primaryId === null || !circuit ? null : circuit.getPartEntry(primaryId)
      const component = entry
        ? findCatalogComponent(catalogRef.current, entry.part.type)
        : undefined

      if (!circuit || !entry || !component) {
        setSelectedPinRows([])
        refreshVisuals()
        return
      }

      setSelectedPinRows(
        component.pins.map((pin) => {
          const pinAnchor = circuit.getPinAnchor(entry.part.id, pin.id)
          return {
            pin,
            category: getBuilderPinCategory(pin.role),
            confidence: pinAnchor?.anchor.confidence ?? 'unknown',
            source: pinAnchor?.anchor.source,
            note: pinAnchor?.anchor.note,
          }
        }),
      )
      refreshVisuals()
    },
    [refreshVisuals],
  )

  const selectWire = useCallback(
    (wireId: number | null) => {
      selectedWireRef.current = wireId
      setSelectedWireId(wireId)
      if (wireId !== null) {
        selectedRef.current = null
        selectedIdsRef.current = []
        setSelectedPartId(null)
        setSelectedPartIds([])
        setSelectedPinRows([])
        const wire = wiresRef.current.find((item) => item.id === wireId)
        if (wire?.color) {
          wireColorRef.current = wire.color
          setWireColor(wire.color)
        }
        if (wire?.style) {
          wireStyleRef.current = wire.style
          setWireStyle(wire.style)
        }
        if (typeof wire?.archHeight === 'number') {
          wireArchRef.current = wire.archHeight
          setWireArchHeight(wire.archHeight)
        }
      }
      refreshVisuals()
    },
    [refreshVisuals],
  )

  const removeWirePreview = useCallback(() => {
    const preview = wirePreviewRef.current
    if (preview) {
      preview.removeFromParent()
      disposeObject3D(preview)
      wirePreviewRef.current = null
      markDirty()
    }
  }, [markDirty])

  const deleteWireById = useCallback(
    (wireId: number) => {
      pushHistory()
      wiresRef.current = wiresRef.current.filter((wire) => wire.id !== wireId)
      setWires((current) => current.filter((wire) => wire.id !== wireId))
      if (selectedWireRef.current === wireId) selectWire(null)
      else refreshVisuals()
      setNotice(`Đã xóa dây #${wireId}`)
    },
    [pushHistory, refreshVisuals, selectWire, setWires],
  )

  const changeWireColor = useCallback(
    (color: string) => {
      wireColorRef.current = color
      setWireColor(color)
      const wireId = selectedWireRef.current
      if (wireId === null) return

      pushHistory()
      wiresRef.current = wiresRef.current.map((wire) =>
        wire.id === wireId ? { ...wire, color } : wire,
      )
      setWires((current) =>
        current.map((wire) => (wire.id === wireId ? { ...wire, color } : wire)),
      )
      setNotice(`Đã đổi màu dây #${wireId}`)
    },
    [pushHistory, setWires],
  )

  const changeWireStyle = useCallback(
    (style: WireDisplayStyle) => {
      wireStyleRef.current = style
      setWireStyle(style)
      const wireId = selectedWireRef.current
      if (wireId === null) return

      pushHistory()
      wiresRef.current = wiresRef.current.map((wire) =>
        wire.id === wireId ? { ...wire, style } : wire,
      )
      setWires((current) =>
        current.map((wire) => (wire.id === wireId ? { ...wire, style } : wire)),
      )
      setNotice(`Đã đổi kiểu đi dây #${wireId}: ${style}`)
    },
    [pushHistory, setWires],
  )

  const changeWireArchHeight = useCallback(
    (archHeight: number) => {
      wireArchRef.current = archHeight
      setWireArchHeight(archHeight)
      const wireId = selectedWireRef.current
      if (wireId === null) return

      wiresRef.current = wiresRef.current.map((wire) =>
        wire.id === wireId ? { ...wire, archHeight } : wire,
      )
      setWires((current) =>
        current.map((wire) => (wire.id === wireId ? { ...wire, archHeight } : wire)),
      )
    },
    [setWires],
  )

  const cancelWire = useCallback(() => {
    if (!pendingPinRef.current) return
    pendingPinRef.current = null
    setPendingPin(null)
    removeWirePreview()
    refreshVisuals()
    setNotice('Đã hủy thao tác nối dây')
  }, [refreshVisuals, removeWirePreview])

  const updateWirePreview = useCallback(
    (clientX: number, clientY: number) => {
      const circuit = circuitRef.current
      const pending = pendingPinRef.current
      if (!circuit || !pending) {
        removeWirePreview()
        return
      }

      const start = circuit.getPinWorldPosition(pending.partId, pending.pinId)
      const cursor = pointerToTable(clientX, clientY)
      if (!start || !cursor) {
        removeWirePreview()
        return
      }

      const previous = wirePreviewRef.current
      if (previous) {
        previous.removeFromParent()
        disposeObject3D(previous)
        wirePreviewRef.current = null
      }

      const preview = circuit.buildWireMesh(start, cursor, wireColorRef.current, {
        preview: true,
        style: wireStyleRef.current,
        archHeight: wireArchRef.current,
        wireId: pending.partId * 101 + pending.pinId.length,
      })
      preview.userData.pduavPreview = true
      wirePreviewRef.current = preview
      markDirty()
    },
    [markDirty, pointerToTable, removeWirePreview],
  )

  const handleWirePinClick = useCallback(
    (pin: PinMarkerData) => {
      const pending = pendingPinRef.current
      if (!pending) {
        if (selectedWireRef.current !== null) {
          selectedWireRef.current = null
          setSelectedWireId(null)
        }
        pendingPinRef.current = pin
        setPendingPin(pin)
        refreshVisuals()
        setNotice(`Bắt đầu nối từ ${pin.label} · chọn chân thứ hai hoặc ESC để hủy`)
        return
      }

      if (isSameBuilderPin(pending, pin)) {
        setNotice('Không thể nối một chân với chính nó. Chọn chân khác hoặc ESC để hủy.')
        return
      }

      const partA = partsRef.current.find((part) => part.id === pending.partId)
      const partB = partsRef.current.find((part) => part.id === pin.partId)
      if (!partA || !partB) {
        setNotice('Không tìm thấy linh kiện của chân đã chọn.')
        return
      }

      if (hasBuilderWireBetween(wiresRef.current, pending, pin)) {
        setNotice('Hai chân này đã có dây. Chọn cặp chân khác hoặc ESC để hủy.')
        return
      }

      const baseWire = createBuilderWire({
        id: getNextBuilderWireId(wiresRef.current),
        color: wireColorRef.current,
        catalog: catalogRef.current,
        partA,
        pinAId: pending.pinId,
        partB,
        pinBId: pin.pinId,
      })
      if (!baseWire) {
        setNotice('Không tạo được dây: chân chưa có anchor 3D hợp lệ.')
        return
      }

      const wire: Wire = {
        ...baseWire,
        style: wireStyleRef.current,
        archHeight: wireArchRef.current,
      }

      pushHistory()
      const nextWires = [...wiresRef.current, wire]
      wiresRef.current = nextWires
      setWires(nextWires)
      pendingPinRef.current = null
      setPendingPin(null)
      removeWirePreview()
      selectedWireRef.current = wire.id
      setSelectedWireId(wire.id)
      selectedRef.current = null
      selectedIdsRef.current = []
      setSelectedPartId(null)
      setSelectedPartIds([])
      setSelectedPinRows([])
      refreshVisuals()

      const immediateErc = runCircuitErc(catalogRef.current, partsRef.current, nextWires)
      const firstErr = immediateErc.find((issue) => issue.severity === 'error')
      if (firstErr) {
        setShowErcDrawer(true)
        setNotice(`CẢNH BÁO ERC (${firstErr.code}): ${firstErr.title}`)
      } else {
        setNotice(`Đã nối ${pending.label} → ${pin.label} bằng dây #${wire.id}`)
      }
    },
    [pushHistory, refreshVisuals, removeWirePreview, setWires],
  )

  const commitPartTransform = useCallback(
    (partId: number, transform: Part3DTransform) => {
      setParts((current) =>
        current.map((part) =>
          part.id === partId ? applyBuilderTransformToPart(part, transform) : part,
        ),
      )
    },
    [setParts],
  )

  const commitGroupTransforms = useCallback(
    (updates: Map<number, Part3DTransform>) => {
      setParts((current) =>
        current.map((part) => {
          const next = updates.get(part.id)
          return next ? applyBuilderTransformToPart(part, next) : part
        }),
      )
    },
    [setParts],
  )

  const updateSelectedTransformField = useCallback(
    (field: 'x' | 'y' | 'z' | 'rotationY', value: number) => {
      const partId = selectedRef.current
      const circuit = circuitRef.current
      if (partId === null || !circuit || !Number.isFinite(value)) return
      const current = circuit.getPartTransform(partId)
      if (!current) return

      pushHistory()
      const clamped =
        field === 'x'
          ? Math.min(TABLE_WIDTH / 2 - 1, Math.max(-TABLE_WIDTH / 2 + 1, value))
          : field === 'z'
            ? Math.min(TABLE_DEPTH / 2 - 1, Math.max(-TABLE_DEPTH / 2 + 1, value))
            : field === 'y'
              ? Math.min(5, Math.max(0, value))
              : value
      const next = normalizePart3DTransform({ ...current, [field]: clamped })
      circuit.updatePartTransform(partId, next)
      commitPartTransform(partId, next)
      refreshVisuals()
    },
    [commitPartTransform, pushHistory, refreshVisuals],
  )

  const rotatePartBy = useCallback(
    (partId: number, deltaDegrees: number) => {
      const circuit = circuitRef.current
      if (!circuit) return
      const targetIds = selectedIdsRef.current.includes(partId)
        ? selectedIdsRef.current
        : [partId]
      pushHistory()

      const updates = new Map<number, Part3DTransform>()
      for (const id of targetIds) {
        const current = circuit.getPartTransform(id)
        if (!current) continue
        const raw = (current.rotationY ?? 0) + deltaDegrees
        const rotationY = snapRef.current
          ? Math.round(raw / SNAP_ROTATE_STEP) * SNAP_ROTATE_STEP
          : raw
        const next = normalizePart3DTransform({ ...current, rotationY })
        circuit.rotatePart(id, { rotationY })
        updates.set(id, next)
      }
      commitGroupTransforms(updates)
      refreshVisuals()
      setNotice(`Đã xoay ${updates.size} linh kiện (${deltaDegrees > 0 ? '+' : ''}${deltaDegrees}°)`)
    },
    [commitGroupTransforms, pushHistory, refreshVisuals],
  )

  const deletePartById = useCallback(
    (partId: number) => {
      const targetIds = selectedIdsRef.current.includes(partId)
        ? [...selectedIdsRef.current]
        : [partId]
      const targetSet = new Set(targetIds)

      pushHistory()
      for (const id of targetIds) {
        circuitRef.current?.removePart(id)
      }
      setParts((current) => current.filter((part) => !targetSet.has(part.id)))
      wiresRef.current = wiresRef.current.filter(
        (wire) =>
          (wire.a.partId === undefined || !targetSet.has(wire.a.partId)) &&
          (wire.b.partId === undefined || !targetSet.has(wire.b.partId)),
      )
      setWires((current) =>
        current.filter(
          (wire) =>
            (wire.a.partId === undefined || !targetSet.has(wire.a.partId)) &&
            (wire.b.partId === undefined || !targetSet.has(wire.b.partId)),
        ),
      )
      if (pendingPinRef.current && targetSet.has(pendingPinRef.current.partId)) cancelWire()
      selectPart(null)
      setNotice(`Đã xóa ${targetIds.length} linh kiện và các dây liên quan`)
    },
    [cancelWire, pushHistory, selectPart, setParts, setWires],
  )

  const duplicateSelectedParts = useCallback(() => {
    const circuit = circuitRef.current
    if (!circuit || selectedIdsRef.current.length === 0) return

    pushHistory()
    const createdParts: PlacedPart[] = []
    let existingParts = [...partsRef.current]
    const existingIds = [...circuit.getPartIds()]

    for (const id of selectedIdsRef.current) {
      const source = existingParts.find((p) => p.id === id)
      const comp = source ? findCatalogComponent(catalogRef.current, source.type) : undefined
      if (!source || !comp) continue
      const t = circuit.getPartTransform(id) ?? resolvePart3DTransform(source)
      const nextId = getNextBuilderPartId(existingParts, existingIds)
      existingIds.push(nextId)
      const nextTransform: Part3DTransform = {
        ...t,
        x: Math.min(TABLE_WIDTH / 2 - 1, t.x + 1.5),
        z: Math.min(TABLE_DEPTH / 2 - 1, t.z + 1.0),
      }
      const dup = createBuilderPlacedPart(comp, nextId, nextTransform)
      circuit.addPart(dup, comp)
      createdParts.push(dup)
      existingParts = [...existingParts, dup]
    }

    if (createdParts.length === 0) return
    partsRef.current = existingParts
    setParts(existingParts)
    const newIds = createdParts.map((p) => p.id)
    selectedIdsRef.current = newIds
    setSelectedPartIds(newIds)
    selectPart(newIds[newIds.length - 1], false)
    selectedIdsRef.current = newIds
    setSelectedPartIds(newIds)
    setNotice(`Đã nhân bản ${createdParts.length} linh kiện`)
  }, [pushHistory, selectPart, setParts])

  const autoAlignParts = useCallback(() => {
    const circuit = circuitRef.current
    if (!circuit || partsRef.current.length === 0) return

    const targetIds =
      selectedIdsRef.current.length > 1
        ? selectedIdsRef.current
        : partsRef.current.map((p) => p.id)

    pushHistory()
    const cols = Math.max(1, Math.min(4, Math.ceil(Math.sqrt(targetIds.length))))
    const stepX = 4.6
    const stepZ = 3.8
    const rows = Math.ceil(targetIds.length / cols)
    const startX = -((cols - 1) * stepX) / 2
    const startZ = -((rows - 1) * stepZ) / 2

    const updates = new Map<number, Part3DTransform>()
    targetIds.forEach((id, idx) => {
      const col = idx % cols
      const row = Math.floor(idx / cols)
      const current = circuit.getPartTransform(id)
      const next = normalizePart3DTransform({
        x: snapBuilderPoint(startX + col * stepX, 0, GRID_STEP, true).x,
        y: TABLE_Y,
        z: snapBuilderPoint(0, startZ + row * stepZ, GRID_STEP, true).z,
        rotationY: current?.rotationY ?? 0,
      })
      circuit.updatePartTransform(id, next)
      updates.set(id, next)
    })

    commitGroupTransforms(updates)
    refreshVisuals()
    setNotice(`Đã tự căn chỉnh ${updates.size} linh kiện theo lưới`)
  }, [commitGroupTransforms, pushHistory, refreshVisuals])

  const takeSnapshot = useCallback(() => {
    const renderer = rendererRef.current
    const scene = sceneRef.current
    const camera = cameraRef.current
    if (!renderer || !scene || !camera) return
    renderer.render(scene, camera)
    const a = document.createElement('a')
    a.href = renderer.domElement.toDataURL('image/png')
    a.download = `${projectName.toLowerCase().replace(/\s+/g, '-')}-3d.png`
    a.click()
    setNotice('Đã chụp ảnh thiết kế 3D (.png)')
  }, [projectName])

  const handleOpenProjectFile = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0]
      if (!file) return
      const reader = new FileReader()
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result)) as ProjectBundle
          if (parsed && Array.isArray(parsed.parts) && Array.isArray(parsed.wires)) {
            pushHistory()
            onLoadProjectBundle(parsed)
            setNotice(`Đã mở dự án: ${parsed.projectName || file.name}`)
          }
        } catch {
          setNotice('File dự án không hợp lệ.')
        }
      }
      reader.readAsText(file)
      event.target.value = ''
    },
    [onLoadProjectBundle, pushHistory],
  )

  const handleExportProjectJson = useCallback(() => {
    onSaveProject()
    const bundle: ProjectBundle = {
      version: '2.0.0',
      projectName,
      savedAt: new Date().toISOString(),
      hardwareProfile: sim.hardwareProfile,
      parts: partsRef.current,
      wires: wiresRef.current,
      code: localStorage.getItem('pduav-code') || '',
      zones: sim.zones,
      lampCount: sim.lampCount,
      customComponents: catalogRef.current.filter((c) => c.isCustom),
    }
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${projectName.toLowerCase().replace(/\s+/g, '-')}.pduav.json`
    a.click()
    URL.revokeObjectURL(url)
    setNotice('Đã lưu dự án cục bộ và tải file .pduav.json')
  }, [onSaveProject, projectName, sim.hardwareProfile, sim.lampCount, sim.zones])

  const addPartFromCatalog = useCallback(
    (component: HardwareComponent, transform: Part3DTransform) => {
      const circuit = circuitRef.current
      if (!circuit) return

      const id = getNextBuilderPartId(partsRef.current, circuit.getPartIds())
      const part = createBuilderPlacedPart(component, id, transform)
      const entry = circuit.addPart(part, component)
      if (!entry) {
        setNotice(`Không thể thêm ${component.name}: thiếu dữ liệu model/catalog.`)
        return
      }
      pushHistory()
      partsRef.current = [...partsRef.current, part]
      selectPart(id)
      setParts((current) => [...current, part])
      const placeholder = isPlaceholderModel(component.type)
      setNotice(
        placeholder
          ? `Đã thêm ${component.name} (#${id}) dưới dạng placeholder 3D`
          : `Đã thêm ${component.name} (#${id})`,
      )
    },
    [pushHistory, selectPart, setParts],
  )

  const addPartAtFreeSpot = useCallback(
    (component: HardwareComponent) => {
      const circuit = circuitRef.current
      if (!circuit) return
      const transforms = circuit
        .getPartIds()
        .map((id) => circuit.getPartTransform(id))
        .filter((value): value is Part3DTransform => value !== null)
      const position = findFreeBuilderPlacement(transforms)
      addPartFromCatalog(component, {
        x: position.x,
        y: position.y,
        z: position.z,
        rotationY: 0,
      })
    },
    [addPartFromCatalog],
  )

  const resetCamera = useCallback(() => {
    const orbit = orbitRef.current
    orbit.theta = 0.72
    orbit.phi = 0.92
    orbit.radius = 13.5
    orbit.targetX = 0
    orbit.targetY = 0.45
    orbit.targetZ = 0
    markDirty()
    setNotice('Đã reset camera')
  }, [markDirty])

  const raycastScene = useCallback((clientX: number, clientY: number): SceneHit => {
    const container = mountRef.current
    const camera = cameraRef.current
    const circuit = circuitRef.current
    if (!container || !camera || !circuit) return null

    const rect = container.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return null

    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    )
    camera.updateMatrixWorld()
    const raycaster = new THREE.Raycaster()
    raycaster.setFromCamera(ndc, camera)

    const pinRoot = pinsRootRef.current
    if (pinRoot) {
      const pinHits = raycaster.intersectObjects(pinRoot.children, false)
      const pinData = pinHits[0]?.object.userData.pduavPin as PinMarkerData | undefined
      if (pinData) return { kind: 'pin', data: pinData }
    }

    const wireTargets = circuit.wiresRoot.children.filter(
      (object) => object.userData.pduavPreview !== true,
    )
    const wireHits = raycaster.intersectObjects(wireTargets, true)
    for (const hit of wireHits) {
      const wireId = hit.object.userData.pduavWireId as number | undefined
      if (wireId !== undefined) return { kind: 'wire', wireId }
    }

    const partHits = raycaster.intersectObjects(circuit.getRaycastTargets(), true)
    for (const hit of partHits) {
      const partId = hit.object.userData.pduavPartId as number | undefined
      if (partId !== undefined) return { kind: 'part', partId }
    }
    return null
  }, [])

  const updatePinHover = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const hit = raycastScene(event.clientX, event.clientY)
      const rect = mountRef.current?.getBoundingClientRect()
      if (hit?.kind === 'pin' && rect) {
        setHoveredPin({
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
          data: hit.data,
        })
      } else {
        setHoveredPin(null)
      }
    },
    [raycastScene],
  )

  const removeGhost = useCallback(() => {
    const scene = sceneRef.current
    const ghost = ghostRef.current
    if (scene && ghost) {
      ghost.removeFromParent()
      disposeObject3D(ghost)
    }
    ghostRef.current = null
    dragTypeRef.current = null
    markDirty()
  }, [markDirty])

  const startGhost = useCallback(
    (component: HardwareComponent) => {
      const scene = sceneRef.current
      if (!scene) return

      removeGhost()
      const model = buildComponentModel(component.type, component)
      if (!model) return

      model.group.traverse((object) => {
        const disposable = object as DisposableObject
        if (!disposable.material) return
        const materials = Array.isArray(disposable.material)
          ? disposable.material
          : [disposable.material]
        for (const material of materials) {
          material.transparent = true
          material.opacity = 0.45
          material.depthWrite = false
        }
      })
      model.group.position.set(0, TABLE_Y, 0)
      model.group.visible = false
      scene.add(model.group)
      ghostRef.current = model.group
      dragTypeRef.current = component.type
      markDirty()
    },
    [markDirty, removeGhost],
  )

  const updateGhostFromPointer = useCallback(
    (clientX: number, clientY: number) => {
      const ghost = ghostRef.current
      if (!ghost) return
      const hit = pointerToTable(clientX, clientY)
      if (!hit) return

      const snapped = snapBuilderPoint(hit.x, hit.z, GRID_STEP, snapRef.current)
      ghost.position.set(snapped.x, TABLE_Y, snapped.z)
      ghost.visible = true
      markDirty()
    },
    [markDirty, pointerToTable],
  )

  // WebGL scene, bench, lighting and camera. The existing Viewer has its own scene.
  useEffect(() => {
    const container = mountRef.current
    if (!container) return

    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    } catch (error) {
      container.innerHTML = `<div class="missing-photo-box">${error instanceof Error ? error.message : 'Không thể khởi tạo WebGL context.'}</div>`
      return
    }

    const width = Math.max(320, container.clientWidth)
    const height = Math.max(360, container.clientHeight)
    renderer.setSize(width, height)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    container.appendChild(renderer.domElement)
    rendererRef.current = renderer

    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#0b121c')
    sceneRef.current = scene

    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 200)
    cameraRef.current = camera

    scene.add(new THREE.AmbientLight('#ffffff', 0.9))
    const keyLight = new THREE.DirectionalLight('#ffffff', 1.25)
    keyLight.position.set(8, 14, 10)
    scene.add(keyLight)
    const fillLight = new THREE.DirectionalLight('#93c5fd', 0.5)
    fillLight.position.set(-8, 6, -8)
    scene.add(fillLight)

    const bench = new THREE.Mesh(
      new THREE.BoxGeometry(TABLE_WIDTH, 0.2, TABLE_DEPTH),
      new THREE.MeshStandardMaterial({ color: '#162436', roughness: 0.75, metalness: 0.05 }),
    )
    bench.position.y = -0.12
    scene.add(bench)

    const grid = new THREE.GridHelper(TABLE_WIDTH, TABLE_WIDTH / GRID_STEP, '#3b82f6', '#1e293b')
    grid.position.y = -0.005
    scene.add(grid)

    const circuit = new ThreeCircuitScene(scene, {
      wireRadius: 0.05,
      wireSegments: 28,
      wireColor: DEFAULT_BUILDER_WIRE_COLOR,
    })
    circuitRef.current = circuit

    const pinsRoot = new THREE.Group()
    pinsRoot.name = 'PDUAV_3D_PIN_MARKERS'
    scene.add(pinsRoot)
    pinsRootRef.current = pinsRoot

    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const orbit = orbitRef.current
      orbit.radius = Math.min(30, Math.max(4, orbit.radius + event.deltaY * 0.01))
      markDirty()
    }
    container.addEventListener('wheel', onWheel, { passive: false })

    const resizeObserver = new ResizeObserver(() => {
      const currentRenderer = rendererRef.current
      const currentCamera = cameraRef.current
      if (!currentRenderer || !currentCamera) return
      const nextWidth = Math.max(320, container.clientWidth)
      const nextHeight = Math.max(360, container.clientHeight)
      currentCamera.aspect = nextWidth / nextHeight
      currentCamera.updateProjectionMatrix()
      currentRenderer.setSize(nextWidth, nextHeight)
      markDirty()
    })
    resizeObserver.observe(container)

    let rafId = 0
    const tick = () => {
      if (
        dirtyRef.current &&
        rendererRef.current &&
        sceneRef.current &&
        cameraRef.current
      ) {
        const orbit = orbitRef.current
        const sinPhi = Math.sin(orbit.phi)
        cameraRef.current.position.set(
          orbit.targetX + orbit.radius * sinPhi * Math.sin(orbit.theta),
          orbit.targetY + orbit.radius * Math.cos(orbit.phi),
          orbit.targetZ + orbit.radius * sinPhi * Math.cos(orbit.theta),
        )
        cameraRef.current.lookAt(orbit.targetX, orbit.targetY, orbit.targetZ)
        rendererRef.current.render(sceneRef.current, cameraRef.current)
        dirtyRef.current = false
      }
      rafId = requestAnimationFrame(tick)
    }
    tick()

    return () => {
      cancelAnimationFrame(rafId)
      resizeObserver.disconnect()
      container.removeEventListener('wheel', onWheel)
      renderer.domElement.remove()

      const ghost = ghostRef.current
      if (ghost) {
        ghost.removeFromParent()
        disposeObject3D(ghost)
        ghostRef.current = null
      }
      const helper = selectionHelperRef.current
      if (helper) {
        helper.removeFromParent()
        helper.geometry.dispose()
        helper.material.dispose()
        selectionHelperRef.current = null
      }
      const wireHelper = wireSelectionHelperRef.current
      if (wireHelper) {
        wireHelper.removeFromParent()
        wireHelper.geometry.dispose()
        wireHelper.material.dispose()
        wireSelectionHelperRef.current = null
      }
      const preview = wirePreviewRef.current
      if (preview) {
        preview.removeFromParent()
        disposeObject3D(preview)
        wirePreviewRef.current = null
      }
      if (pinsRootRef.current) clearGroup(pinsRootRef.current)
      circuit.dispose()
      disposeObject3D(scene)
      renderer.dispose()

      circuitRef.current = null
      pinsRootRef.current = null
      rendererRef.current = null
      sceneRef.current = null
      cameraRef.current = null
    }
  }, [markDirty])

  // Reconcile shared PlacedPart state with the 3D scene without rebuilding on every drag frame.
  useEffect(() => {
    const circuit = circuitRef.current
    if (!circuit) return

    const supported = parts.filter((part) => findCatalogComponent(catalog, part.type))
    const supportedIds = new Set(supported.map((part) => part.id))

    for (const id of circuit.getPartIds()) {
      if (!supportedIds.has(id)) circuit.removePart(id)
    }

    for (const part of supported) {
      const incoming = resolvePart3DTransform(part)
      const current = circuit.getPartTransform(part.id)
      const component = findCatalogComponent(catalog, part.type)
      if (!current) circuit.addPart(part, component)
      else if (!transformsEqual(current, incoming)) circuit.updatePartTransform(part.id, incoming)
    }

    refreshVisuals()
  }, [parts, catalog, refreshVisuals])

  useEffect(() => {
    partsRef.current = parts
  }, [parts])

  useEffect(() => {
    wiresRef.current = wires
    const circuit = circuitRef.current
    if (!circuit) return
    circuit.setWires(wires)
    markDirty()
    refreshVisuals()
  }, [wires, markDirty, refreshVisuals])

  // Giữ endpoint 2D của dây bám theo part sau khi di chuyển/xoay trong Builder 3D.
  useEffect(() => {
    let changed = false
    const next = wires.map((wire) => {
      const partA =
        wire.a.partId === undefined
          ? undefined
          : parts.find((part) => part.id === wire.a.partId)
      const partB =
        wire.b.partId === undefined
          ? undefined
          : parts.find((part) => part.id === wire.b.partId)
      const endpointA =
        partA && wire.a.pinId
          ? createBuilderWireEndpoint(catalog, partA, wire.a.pinId)
          : null
      const endpointB =
        partB && wire.b.pinId
          ? createBuilderWireEndpoint(catalog, partB, wire.b.pinId)
          : null

      const endpointChanged = (
        current: typeof wire.a,
        updated: typeof wire.a | null,
      ) =>
        updated !== null &&
        (Math.abs(current.x - updated.x) > 0.01 ||
          Math.abs(current.y - updated.y) > 0.01 ||
          current.pinLabel !== updated.pinLabel)

      if (endpointChanged(wire.a, endpointA) || endpointChanged(wire.b, endpointB)) {
        changed = true
        return {
          ...wire,
          a: endpointA ? { ...wire.a, ...endpointA } : wire.a,
          b: endpointB ? { ...wire.b, ...endpointB } : wire.b,
        }
      }
      return wire
    })
    if (changed) setWires(next)
  }, [catalog, parts, setWires, wires])

  useEffect(() => {
    catalogRef.current = catalog
    refreshVisuals()
  }, [catalog, refreshVisuals])

  useEffect(() => {
    toolRef.current = tool
    if (tool !== 'wire' && pendingPinRef.current) {
      pendingPinRef.current = null
      setPendingPin(null)
      removeWirePreview()
    }
    refreshVisuals()
  }, [refreshVisuals, removeWirePreview, tool])

  useEffect(() => {
    snapRef.current = snapEnabled
  }, [snapEnabled])

  useEffect(() => {
    showPinsRef.current = showAllPins
    refreshVisuals()
  }, [showAllPins, refreshVisuals])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      const partId = selectedRef.current
      const wireId = selectedWireRef.current

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        redo()
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd') {
        event.preventDefault()
        duplicateSelectedParts()
        return
      }

      if (event.key === 'Escape') {
        if (pendingPinRef.current) {
          event.preventDefault()
          cancelWire()
        } else if (wireId !== null) {
          event.preventDefault()
          selectWire(null)
        } else if (partId !== null) {
          event.preventDefault()
          selectPart(null)
        }
        return
      }

      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (wireId !== null) {
          event.preventDefault()
          deleteWireById(wireId)
        } else if (partId !== null) {
          event.preventDefault()
          deletePartById(partId)
        }
        return
      }

      if (event.key.toLowerCase() === 'r' && partId !== null) {
        event.preventDefault()
        rotatePartBy(partId, ROTATE_STEP)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    cancelWire,
    deletePartById,
    deleteWireById,
    duplicateSelectedParts,
    redo,
    rotatePartBy,
    selectPart,
    selectWire,
    undo,
  ])

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1 && event.button !== 2) return

    const interaction = interactionRef.current
    interaction.mode = null
    interaction.lastX = event.clientX
    interaction.lastY = event.clientY
    interaction.moved = false
    interaction.partId = undefined
    interaction.keepSelection = false

    const panRequested =
      event.button === 1 || event.button === 2 || event.shiftKey

    if (!panRequested) {
      const hit = raycastScene(event.clientX, event.clientY)

      if (toolRef.current === 'wire') {
        interaction.keepSelection = true
        if (hit?.kind === 'pin') {
          const rect = mountRef.current?.getBoundingClientRect()
          setHoveredPin({
            x: rect ? event.clientX - rect.left : 0,
            y: rect ? event.clientY - rect.top : 0,
            data: hit.data,
          })
          handleWirePinClick(hit.data)
          return
        }
        if (hit?.kind === 'wire') {
          selectWire(hit.wireId)
          return
        }
        if (hit?.kind === 'part') {
          selectPart(hit.partId)
        } else if (pendingPinRef.current) {
          setNotice('Chân thứ hai phải là một pin anchor. Chọn pin khác hoặc ESC để hủy.')
        }
      } else if (hit?.kind === 'wire') {
        selectWire(hit.wireId)
        interaction.keepSelection = true
        return
      } else if (hit?.kind === 'pin') {
        selectPart(hit.data.partId)
        const rect = mountRef.current?.getBoundingClientRect()
        setHoveredPin({
          x: rect ? event.clientX - rect.left : 0,
          y: rect ? event.clientY - rect.top : 0,
          data: hit.data,
        })
        interaction.keepSelection = true
      } else if (hit?.kind === 'part') {
        const additive = event.ctrlKey || event.metaKey
        const alreadyInGroup = selectedIdsRef.current.includes(hit.partId)
        if (additive) {
          selectPart(hit.partId, true)
        } else if (!alreadyInGroup || toolRef.current !== 'move') {
          selectPart(hit.partId, false)
        }

        const transform = circuitRef.current?.getPartTransform(hit.partId)
        if (transform && (toolRef.current === 'move' || (!additive && toolRef.current === 'select'))) {
          const tablePoint = pointerToTable(event.clientX, event.clientY)
          if (tablePoint && toolRef.current === 'move') {
            const activeIds = selectedIdsRef.current.includes(hit.partId)
              ? selectedIdsRef.current
              : [hit.partId]
            const groupStarts = new Map<number, { x: number; z: number }>()
            for (const gid of activeIds) {
              const gt = circuitRef.current?.getPartTransform(gid)
              if (gt) groupStarts.set(gid, { x: gt.x, z: gt.z })
            }
            interaction.mode = 'part'
            interaction.partId = hit.partId
            interaction.grabOffsetX = transform.x - tablePoint.x
            interaction.grabOffsetZ = transform.z - tablePoint.z
            interaction.dragOriginX = transform.x
            interaction.dragOriginZ = transform.z
            interaction.groupStartPositions = groupStarts
            interaction.pointerId = event.pointerId
            capturePointer(event.currentTarget, event.pointerId)
            return
          }
        }
        if (transform && toolRef.current === 'rotate') {
          interaction.mode = 'rotate'
          interaction.partId = hit.partId
          interaction.startRotation = transform.rotationY ?? 0
          interaction.rotationAccumulator = 0
          interaction.pointerId = event.pointerId
          capturePointer(event.currentTarget, event.pointerId)
          return
        }
        return
      }
    }

    interaction.mode = panRequested ? 'pan' : 'orbit'
    interaction.pointerId = event.pointerId
    capturePointer(event.currentTarget, event.pointerId)
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const interaction = interactionRef.current
    const circuit = circuitRef.current

    if (interaction.mode === null) {
      updatePinHover(event)
      if (pendingPinRef.current) {
        updateWirePreview(event.clientX, event.clientY)
      }
      return
    }

    const dx = event.clientX - interaction.lastX
    const dy = event.clientY - interaction.lastY
    interaction.lastX = event.clientX
    interaction.lastY = event.clientY
    if (Math.abs(dx) + Math.abs(dy) > 1) interaction.moved = true

    const orbit = orbitRef.current
    if (interaction.mode === 'orbit') {
      orbit.theta -= dx * 0.008
      orbit.phi = Math.min(2.95, Math.max(0.08, orbit.phi - dy * 0.008))
      markDirty()
    } else if (interaction.mode === 'pan') {
      orbit.targetX -= dx * 0.012
      orbit.targetZ -= dy * 0.012
      markDirty()
    } else if (circuit && interaction.partId !== undefined) {
      if (interaction.mode === 'part') {
        const tablePoint = pointerToTable(event.clientX, event.clientY)
        if (tablePoint) {
          const rawX = tablePoint.x + interaction.grabOffsetX
          const rawZ = tablePoint.z + interaction.grabOffsetZ
          const snapped = snapBuilderPoint(rawX, rawZ, GRID_STEP, snapRef.current)
          const clampedX = Math.min(TABLE_WIDTH / 2 - 1, Math.max(-TABLE_WIDTH / 2 + 1, snapped.x))
          const clampedZ = Math.min(TABLE_DEPTH / 2 - 1, Math.max(-TABLE_DEPTH / 2 + 1, snapped.z))
          const dxGroup = clampedX - (interaction.dragOriginX ?? clampedX)
          const dzGroup = clampedZ - (interaction.dragOriginZ ?? clampedZ)

          if (interaction.groupStartPositions && interaction.groupStartPositions.size > 1) {
            for (const [gid, startPos] of interaction.groupStartPositions.entries()) {
              const gx = Math.min(TABLE_WIDTH / 2 - 1, Math.max(-TABLE_WIDTH / 2 + 1, startPos.x + dxGroup))
              const gz = Math.min(TABLE_DEPTH / 2 - 1, Math.max(-TABLE_DEPTH / 2 + 1, startPos.z + dzGroup))
              circuit.updatePartTransform(gid, { x: gx, z: gz })
            }
          } else {
            circuit.updatePartTransform(interaction.partId, { x: clampedX, z: clampedZ })
          }
          refreshVisuals()
        }
      } else if (interaction.mode === 'rotate') {
        interaction.rotationAccumulator += dx * 0.6
        const raw = interaction.startRotation + interaction.rotationAccumulator
        const rotationY = snapRef.current
          ? Math.round(raw / SNAP_ROTATE_STEP) * SNAP_ROTATE_STEP
          : raw
        circuit.rotatePart(interaction.partId, { rotationY })
        refreshVisuals()
      }
    }

    updatePinHover(event)
    if (pendingPinRef.current) updateWirePreview(event.clientX, event.clientY)
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const interaction = interactionRef.current
    const circuit = circuitRef.current

    if (
      circuit &&
      interaction.partId !== undefined &&
      (interaction.mode === 'part' || interaction.mode === 'rotate') &&
      interaction.moved
    ) {
      pushHistory()
      if (interaction.groupStartPositions && interaction.groupStartPositions.size > 1) {
        const updates = new Map<number, Part3DTransform>()
        for (const gid of interaction.groupStartPositions.keys()) {
          const t = circuit.getPartTransform(gid)
          if (t) updates.set(gid, t)
        }
        commitGroupTransforms(updates)
      } else {
        const transform = circuit.getPartTransform(interaction.partId)
        if (transform) commitPartTransform(interaction.partId, transform)
      }
    }
    interaction.groupStartPositions = undefined

    if (
      interaction.mode === 'orbit' &&
      !interaction.moved &&
      !interaction.keepSelection
    ) {
      selectPart(null)
    }

    interaction.mode = null
    interaction.partId = undefined
    interaction.pointerId = undefined

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const handlePaletteDragStart = (
    event: ReactDragEvent<HTMLButtonElement>,
    component: HardwareComponent,
  ) => {
    event.dataTransfer.setData(DRAG_MIME, component.type)
    event.dataTransfer.effectAllowed = 'copy'
    startGhost(component)
  }

  const handleViewportDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(DRAG_MIME)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    updateGhostFromPointer(event.clientX, event.clientY)
  }

  const handleViewportDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault()
    const type = event.dataTransfer.getData(DRAG_MIME)
    const component = findCatalogComponent(catalog, type)
    const ghost = ghostRef.current
    if (component && ghost) {
      addPartFromCatalog(component, {
        x: ghost.position.x,
        y: TABLE_Y,
        z: ghost.position.z,
        rotationY: 0,
      })
    } else if (component) {
      const point = pointerToTable(event.clientX, event.clientY)
      if (point) {
        const snapped = snapBuilderPoint(point.x, point.z, GRID_STEP, snapRef.current)
        addPartFromCatalog(component, { ...snapped, y: TABLE_Y, rotationY: 0 })
      }
    }
    removeGhost()
  }

  const normalizedQuery = search.trim().toLowerCase()

  const matchesQuery = useCallback(
    (component: HardwareComponent) => {
      if (!normalizedQuery) return true
      return [component.name, component.type, component.id, component.model, component.category]
        .join(' ')
        .toLowerCase()
        .includes(normalizedQuery)
    },
    [normalizedQuery],
  )

  const builderCatalog = useMemo(
    () => catalog.filter((component) => Boolean(getReferenceImage(component))),
    [catalog],
  )

  const availableCategories = useMemo(() => {
    const present = new Set(builderCatalog.map((component) => mapComponentToBuilderCategory(component)))
    return BUILDER_CATEGORIES.filter((cat) => present.has(cat))
  }, [builderCatalog])

  const visibleComponents = useMemo(
    () =>
      builderCatalog.filter((component) => {
        if (!matchesQuery(component)) return false
        if (categoryFilter !== 'ALL' && mapComponentToBuilderCategory(component) !== categoryFilter) {
          return false
        }
        return true
      }),
    [builderCatalog, categoryFilter, matchesQuery],
  )

  const componentGroups = useMemo(() => {
    const groups = new Map<string, HardwareComponent[]>()
    for (const cat of BUILDER_CATEGORIES) {
      groups.set(cat, [])
    }
    for (const component of visibleComponents) {
      const cat = mapComponentToBuilderCategory(component)
      const list = groups.get(cat) ?? []
      list.push(component)
      groups.set(cat, list)
    }
    return Array.from(groups.entries()).filter(([, list]) => list.length > 0)
  }, [visibleComponents])

  const selectedPart = parts.find((part) => part.id === selectedPartId) ?? null
  const selectedPartConnections = useMemo(() => {
    if (selectedPartId === null) return []
    return wires
      .filter((w) => w.a.partId === selectedPartId || w.b.partId === selectedPartId)
      .map((w) => {
        const isA = w.a.partId === selectedPartId
        const localEnd = isA ? w.a : w.b
        const peerEnd = isA ? w.b : w.a
        const peerPart = parts.find((p) => p.id === peerEnd.partId)
        return {
          wire: w,
          localPin: localEnd.pinLabel ?? localEnd.pinId ?? '?',
          peerLabel: `${peerPart?.name ?? `#${peerEnd.partId ?? '?'}`}.${peerEnd.pinLabel ?? peerEnd.pinId ?? '?'}`,
        }
      })
  }, [parts, selectedPartId, wires])

  const selectedComponent = selectedPart
    ? findCatalogComponent(catalog, selectedPart.type)
    : null
  const selectedTransform = selectedPart ? resolvePart3DTransform(selectedPart) : null
  const selectedModelInfo = selectedComponent
    ? getComponentModelInfo(selectedComponent.type)
    : null
  const selectedWire = wires.find((wire) => wire.id === selectedWireId) ?? null
  const pendingPart = pendingPin
    ? parts.find((part) => part.id === pendingPin.partId)
    : null
  const activeWireColor =
    BUILDER_WIRE_COLORS.find((item) => item.value === wireColor) ??
    BUILDER_WIRE_COLORS[0]

  const totalPins = selectedPinRows.length
  const estimatedPins = selectedPinRows.filter((row) => row.confidence === 'estimated').length

  return (
    <div className="workspace-scroll cb3d-root">
      {/* Top Engineering Command Bar */}
      <div className="cb3d-toolbar eng-panel">
        <div className="segmented-control" role="group" aria-label="Dự án">
          <button
            onClick={() => {
              pushHistory()
              onNewProject()
              selectPart(null)
              setNotice('Đã tạo bàn thiết kế trống mới')
            }}
            title="Dự án mới (bàn trống)"
            aria-label="Dự án mới"
          >
            <FilePlus2 size={14} />
          </button>
          <label className="cb3d-seg-file" title="Mở file dự án .pduav.json" aria-label="Mở dự án">
            <FolderOpen size={14} />
            <input type="file" accept=".json" onChange={handleOpenProjectFile} hidden />
          </label>
          <button
            onClick={handleExportProjectJson}
            title="Lưu cục bộ & xuất file .pduav.json"
            aria-label="Lưu dự án"
          >
            <Save size={14} />
          </button>
          <button
            onClick={() => setShowAutoDesign(true)}
            title="AI phân tích yêu cầu tiếng Việt, ánh xạ chân và tự động đấu dây"
          >
            <Sparkles size={13} /> AI
          </button>
          <button
            onClick={() => {
              pushHistory()
              onLoadPreset()
              setNotice('Đã tải mạch mẫu Vườn Hoa Cúc')
            }}
            title="Tải mạch mẫu Vườn Hoa Cúc"
          >
            <Layers size={13} /> Mẫu
          </button>
        </div>

        <div className="segmented-control" role="group" aria-label="Lịch sử">
          <button onClick={undo} disabled={!canUndo} title="Hoàn tác (Ctrl+Z)" aria-label="Undo">
            <Undo2 size={14} />
          </button>
          <button onClick={redo} disabled={!canRedo} title="Làm lại (Ctrl+Y)" aria-label="Redo">
            <Redo2 size={14} />
          </button>
        </div>

        <div className="segmented-control" role="group" aria-label="Công cụ">
          <button
            className={tool === 'select' ? 'active' : ''}
            onClick={() => setTool('select')}
            title="Chọn linh kiện (Ctrl+Click chọn nhiều)"
          >
            <MousePointer2 size={13} /> Chọn
          </button>
          <button
            className={tool === 'move' ? 'active' : ''}
            onClick={() => setTool('move')}
            title="Di chuyển linh kiện hoặc nhóm"
          >
            <Move3D size={13} /> Di chuyển
          </button>
          <button
            className={tool === 'rotate' ? 'active' : ''}
            onClick={() => setTool('rotate')}
            title="Xoay linh kiện"
          >
            <RotateCw size={13} /> Xoay
          </button>
          <button
            className={tool === 'wire' ? 'active' : ''}
            onClick={() => setTool('wire')}
            title="Đấu dây pin-to-pin"
          >
            <Cable size={13} /> Đấu dây
          </button>
        </div>

        <div className="segmented-control" role="group" aria-label="Chỉnh sửa">
          <button
            onClick={() => selectedPartId !== null && rotatePartBy(selectedPartId, -ROTATE_STEP)}
            disabled={selectedPartId === null}
            title="Xoay trái 45°"
            aria-label="Xoay trái 45 độ"
          >
            <RotateCcw size={13} />
          </button>
          <button
            onClick={() => selectedPartId !== null && rotatePartBy(selectedPartId, ROTATE_STEP)}
            disabled={selectedPartId === null}
            title="Xoay phải 45° (R)"
            aria-label="Xoay phải 45 độ"
          >
            <RotateCw size={13} />
          </button>
          <button
            onClick={duplicateSelectedParts}
            disabled={selectedPartIds.length === 0}
            title="Nhân bản (Ctrl+D)"
            aria-label="Nhân bản"
          >
            <Copy size={13} />
          </button>
          <button
            onClick={autoAlignParts}
            disabled={parts.length === 0}
            title="Tự căn chỉnh linh kiện theo lưới"
            aria-label="Căn chỉnh"
          >
            <AlignHorizontalJustifyCenter size={13} />
          </button>
          <button
            onClick={() => {
              if (selectedWireId !== null) deleteWireById(selectedWireId)
              else if (selectedPartId !== null) deletePartById(selectedPartId)
            }}
            disabled={selectedPartId === null && selectedWireId === null}
            title="Xóa đối tượng đang chọn (Delete)"
            aria-label="Xóa"
          >
            <Trash2 size={13} />
          </button>
        </div>

        <div className="segmented-control" role="group" aria-label="Camera">
          <button onClick={takeSnapshot} title="Chụp ảnh 3D (.png)" aria-label="Chụp ảnh">
            <Camera size={13} />
          </button>
          <button onClick={resetCamera} title="Đặt lại góc camera mặc định">
            Reset
          </button>
        </div>

        <label className="cb3d-check" title="Snap theo lưới 0.5 unit">
          <input
            type="checkbox"
            checked={snapEnabled}
            onChange={(event) => setSnapEnabled(event.target.checked)}
          />
          <Grid3X3 size={13} /> Snap
        </label>
        <label className="cb3d-check" title="Hiện pin anchor của mọi linh kiện">
          <input
            type="checkbox"
            checked={showAllPins}
            onChange={(event) => setShowAllPins(event.target.checked)}
          />
          <Eye size={13} /> Chân
        </label>

        <div className="cb3d-toolbar-stats">
          {selectedPartIds.length > 1 && (
            <span className="cb3d-stat" title="Số linh kiện trong nhóm đang chọn">
              <Crosshair size={12} /> {selectedPartIds.length}
            </span>
          )}
          <button
            className={sim.running ? 'btn-warn' : 'btn-primary'}
            onClick={onToggleRun}
            title="Chạy hoặc tạm dừng mô phỏng"
          >
            {sim.running ? <Pause size={13} /> : <Play size={13} />}
            {sim.running ? 'Dừng' : 'Chạy'}
          </button>
          <button
            className={showErcDrawer || ercErrorCount > 0 ? 'btn-warn' : 'btn-secondary'}
            onClick={() => setShowErcDrawer((v) => !v)}
            title={`Kiểm tra ERC (${ercErrorCount} lỗi, ${ercWarnCount} cảnh báo)`}
          >
            <ShieldCheck size={13} /> ERC{ercErrorCount > 0 ? ` (${ercErrorCount})` : ''}
          </button>
          <button
            className="btn-secondary"
            onClick={onGenerateCodeFromCircuit}
            title="Sinh code ESP32 từ sơ đồ mạch hiện tại"
          >
            <Code2 size={13} /> Code
          </button>
        </div>
      </div>

      {(tool === 'wire' || selectedWire !== null) && (
        <div className="cb3d-wirebar eng-panel">
          <div className="cb3d-wirebar-title">
            <Palette size={14} /> Màu dây
            <span className="cb3d-muted">{activeWireColor.label}</span>
          </div>
          <div className="cb3d-wire-colors" role="group" aria-label="Chọn màu dây">
            {BUILDER_WIRE_COLORS.map((color) => (
              <button
                key={color.id}
                type="button"
                className={`cb3d-wire-swatch ${wireColor === color.value ? 'active' : ''}`}
                style={{ background: color.value }}
                onClick={() => changeWireColor(color.value)}
                title={color.label}
                aria-label={color.label}
              />
            ))}
          </div>

          <div className="segmented-control" role="group" aria-label="Đường đi dây 3D">
            <button
              type="button"
              className={wireStyle === 'curve3d' ? 'active' : ''}
              onClick={() => changeWireStyle('curve3d')}
            >
              Cong 3D
            </button>
            <button
              type="button"
              className={wireStyle === 'orthogonal3d' ? 'active' : ''}
              onClick={() => changeWireStyle('orthogonal3d')}
            >
              Vuông góc 90°
            </button>
            <button
              type="button"
              className={wireStyle === 'flat3d' ? 'active' : ''}
              onClick={() => changeWireStyle('flat3d')}
            >
              Thấp
            </button>
          </div>

          <label className="cb3d-check">
            Độ cao dây:
            <input
              type="range"
              min={0.2}
              max={2.4}
              step={0.1}
              value={wireArchHeight}
              onChange={(event) => changeWireArchHeight(Number(event.target.value))}
              style={{ width: 80 }}
            />
            <span className="mono">{wireArchHeight.toFixed(1)}</span>
          </label>

          {pendingPin && (
            <div className="cb3d-wire-status pending">
              <CircleDot size={13} />
              <span>
                Đang nối từ <strong>{pendingPart?.name ?? `#${pendingPin.partId}`}</strong> ·{' '}
                <span className="mono">{pendingPin.label}</span>
              </span>
              <button type="button" onClick={cancelWire} title="Hủy nối dây (Esc)">
                <XCircle size={13} /> Hủy
              </button>
            </div>
          )}

          {selectedWire && (
            <div className="cb3d-wire-status selected">
              <Link2 size={13} />
              <span>
                Đang chọn dây <strong>#{selectedWire.id}</strong> ·{' '}
                {selectedWire.a.pinLabel ?? selectedWire.a.pinId ?? 'A'} →{' '}
                {selectedWire.b.pinLabel ?? selectedWire.b.pinId ?? 'B'}
              </span>
              <button
                type="button"
                className="cb3d-danger"
                onClick={() => deleteWireById(selectedWire.id)}
                title="Xóa dây đang chọn (Delete)"
              >
                <Trash2 size={13} /> Xóa dây
              </button>
            </div>
          )}

          {!pendingPin && !selectedWire && (
            <span className="cb3d-muted">Chọn 2 chân để nối · ESC hủy</span>
          )}
        </div>
      )}

      <div
        className={`cb3d-layout${leftCollapsed ? ' left-collapsed' : ''}${rightCollapsed ? ' right-collapsed' : ''}`}
      >
        <aside className={`cb3d-panel eng-panel${leftCollapsed ? ' collapsed' : ''}`}>
          <div className="cb3d-panel-head">
            {!leftCollapsed && (
              <>
                <h3>Thư viện</h3>
                <span className="cb3d-muted">{catalog.length}</span>
              </>
            )}
            <button
              type="button"
              className="collapse-btn"
              onClick={() => setLeftCollapsed((v) => !v)}
              title={leftCollapsed ? 'Mở thư viện linh kiện' : 'Thu gọn thư viện linh kiện'}
            >
              {leftCollapsed ? '›' : '‹'}
            </button>
          </div>
          {!leftCollapsed && (
            <>
              <label className="cb3d-search">
                <Search size={14} />
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Tìm linh kiện / mã..."
                  aria-label="Tìm linh kiện trong thư viện 3D"
                />
              </label>
              <select
                className="cb3d-cat-select"
                value={categoryFilter}
                onChange={(event) => setCategoryFilter(event.target.value)}
                aria-label="Lọc theo nhóm linh kiện"
              >
                <option value="ALL">Tất cả ({availableCategories.length} nhóm)</option>
                {availableCategories.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>

              <div className="cb3d-library-list">
                {componentGroups.map(([category, components]) => (
                  <section key={category} className="cb3d-group">
                    <h4>{category}</h4>
                    {components.map((component) => {
                      const image = getReferenceImage(component)
                      const placeholder = isPlaceholderModel(component.type)
                      return (
                        <button
                          key={component.type}
                          type="button"
                          className={`cb3d-part-item${placeholder ? ' cb3d-part-placeholder' : ''}`}
                          draggable
                          onDragStart={(event) => handlePaletteDragStart(event, component)}
                          onDragEnd={removeGhost}
                          onClick={() => addPartAtFreeSpot(component)}
                          title={
                            placeholder
                              ? 'Chưa có model 3D chuyên biệt; sẽ thêm bằng placeholder tham chiếu'
                              : 'Nhấp để thêm hoặc kéo vào bàn 3D'
                          }
                        >
                          <span className="cb3d-part-thumb">
                            {image ? (
                              <img
                                src={image}
                                alt=""
                                onError={(event) => {
                                  event.currentTarget.style.display = 'none'
                                }}
                              />
                            ) : (
                              <Box size={18} />
                            )}
                          </span>
                          <span className="cb3d-part-main">
                            <strong>{component.name}</strong>
                            <span className="mono">{component.type}</span>
                            <small>
                              {component.model} · {component.pins.length} chân
                              {placeholder ? ' · placeholder' : ''}
                            </small>
                          </span>
                        </button>
                      )
                    })}
                  </section>
                ))}

                {componentGroups.length === 0 && (
                  <p className="cb3d-muted">Không tìm thấy linh kiện phù hợp.</p>
                )}
              </div>
            </>
          )}
        </aside>

        <div
          ref={mountRef}
          className="cb3d-viewport eng-panel"
          onContextMenu={(event) => event.preventDefault()}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onDragOver={handleViewportDragOver}
          onDrop={handleViewportDrop}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              removeGhost()
            }
          }}
        >
          {hoveredPin && (
            <div
              className="cb3d-pin-tooltip"
              style={{ left: hoveredPin.x + 12, top: hoveredPin.y + 12 }}
            >
              <strong>{hoveredPin.data.label}</strong>
              <span>
                {BUILDER_PIN_CATEGORY_LABEL[hoveredPin.data.category]} · {hoveredPin.data.role} ·{' '}
                {hoveredPin.data.confidence === 'estimated'
                  ? 'vị trí tham chiếu'
                  : hoveredPin.data.confidence}
              </span>
            </div>
          )}
          {parts.length === 0 && (
            <div className="cb3d-empty-hint">
              Kéo hoặc nhấp linh kiện từ thư viện bên trái để bắt đầu
            </div>
          )}
        </div>

        <aside className={`cb3d-panel eng-panel${rightCollapsed ? ' collapsed' : ''}`}>
          <div className="cb3d-panel-head">
            <button
              type="button"
              className="collapse-btn"
              onClick={() => setRightCollapsed((v) => !v)}
              title={rightCollapsed ? 'Mở bảng thông tin & ERC' : 'Thu gọn bảng thông tin & ERC'}
            >
              {rightCollapsed ? '‹' : '›'}
            </button>
            {!rightCollapsed && (
              <>
                <h3>Thuộc tính & ERC</h3>
                {selectedPartId !== null && (
                  <span className="cb3d-muted">#{selectedPartId}</span>
                )}
                {selectedWireId !== null && (
                  <span className="cb3d-muted">Dây #{selectedWireId}</span>
                )}
              </>
            )}
          </div>

          {!rightCollapsed && (
            <>
              {(showErcDrawer || ercErrorCount > 0) && (
            <div className="cb3d-erc-section">
              <div className="cb3d-erc-head">
                <strong>
                  <ShieldCheck size={13} /> Kiểm tra mạch ERC
                </strong>
                <span className="cb3d-muted">
                  {ercErrorCount} lỗi · {ercWarnCount} cảnh báo
                </span>
              </div>
              {ercIssues.length === 0 ? (
                <div className="cb3d-erc-ok">
                  <CheckCircle2 size={14} />
                  <span>
                    {parts.length === 0
                      ? 'Bàn thiết kế đang trống. Thêm linh kiện để kiểm tra ERC.'
                      : 'Không phát hiện lỗi ERC trên mạch hiện tại.'}
                  </span>
                </div>
              ) : (
                <div className="cb3d-erc-list">
                  {ercIssues.slice(0, 12).map((issue) => (
                    <button
                      key={issue.id}
                      type="button"
                      className={`cb3d-erc-item sev-${issue.severity}`}
                      onClick={() => {
                        if (issue.wireId !== undefined) {
                          selectWire(issue.wireId)
                        } else if (issue.partId !== undefined) {
                          selectPart(issue.partId)
                        }
                      }}
                      title={issue.cause}
                    >
                      <span className="cb3d-erc-icon">
                        {issue.severity === 'error' ? (
                          <AlertCircle size={13} />
                        ) : issue.severity === 'warning' ? (
                          <AlertTriangle size={13} />
                        ) : (
                          <Info size={13} />
                        )}
                      </span>
                      <span className="cb3d-erc-body">
                        <strong>
                          {issue.ruleId} · {issue.title}
                        </strong>
                        <small>{issue.detail}</small>
                      </span>
                    </button>
                  ))}
                  {ercIssues.length > 12 && (
                    <span className="cb3d-muted">
                      Còn {ercIssues.length - 12} mục ERC khác (xem chi tiết ở tab Mạch 2D / Báo cáo).
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {selectedWire && (
            <div className="cb3d-wire-card">
              <div className="cb3d-wire-card-title">
                <Cable size={14} /> Dây #{selectedWire.id}
              </div>
              <div className="cb3d-kv">
                <span>Đầu A</span>
                <strong>
                  #{selectedWire.a.partId} · {selectedWire.a.pinLabel ?? selectedWire.a.pinId}
                </strong>
              </div>
              <div className="cb3d-kv">
                <span>Đầu B</span>
                <strong>
                  #{selectedWire.b.partId} · {selectedWire.b.pinLabel ?? selectedWire.b.pinId}
                </strong>
              </div>
              <div className="cb3d-kv">
                <span>Kiểu / Độ cao</span>
                <strong className="mono">
                  {selectedWire.style ?? wireStyle} · {formatNumber(selectedWire.archHeight ?? wireArchHeight)}u
                </strong>
              </div>
              <div className="cb3d-wire-card-colors">
                {BUILDER_WIRE_COLORS.map((color) => (
                  <button
                    key={color.id}
                    type="button"
                    className={`cb3d-wire-swatch ${selectedWire.color === color.value ? 'active' : ''}`}
                    style={{ background: color.value }}
                    onClick={() => changeWireColor(color.value)}
                    title={color.label}
                    aria-label={color.label}
                  />
                ))}
              </div>
              <button
                type="button"
                className="cb3d-wire-delete"
                onClick={() => deleteWireById(selectedWire.id)}
              >
                <Trash2 size={13} /> Xóa dây
              </button>
            </div>
          )}

          {!selectedPart || !selectedComponent || !selectedTransform ? (
            <div className="cb3d-inspector-empty">
              <Info size={18} />
              <p>{selectedWire ? 'Đang chọn dây.' : 'Chọn linh kiện trên bàn 3D.'}</p>
              {notice && <p className="cb3d-muted">{notice}</p>}
            </div>
          ) : (
            <div className="cb3d-inspector">
              <div className="cb3d-inspector-image">
                {getReferenceImage(selectedComponent) ? (
                  <img
                    src={getReferenceImage(selectedComponent)}
                    alt={selectedComponent.name}
                    onError={(event) => {
                      event.currentTarget.style.display = 'none'
                    }}
                  />
                ) : (
                  <Box size={28} />
                )}
              </div>
              <h4>{selectedComponent.name}</h4>
              <div className="cb3d-kv">
                <span>Type</span>
                <strong className="mono">{selectedComponent.type}</strong>
              </div>
              <div className="cb3d-kv">
                <span>Model</span>
                <strong>{selectedComponent.model}</strong>
              </div>
              <div className="cb3d-kv">
                <span>Nhóm</span>
                <strong>{mapComponentToBuilderCategory(selectedComponent)}</strong>
              </div>
              <div className="cb3d-kv">
                <span>Chân catalog</span>
                <strong>{selectedComponent.pins.length}</strong>
              </div>

              <div className="cb3d-transform-grid mono">
                <label>
                  <span>X</span>
                  <input
                    type="number"
                    step={0.25}
                    value={Number(selectedTransform.x.toFixed(2))}
                    onChange={(event) =>
                      updateSelectedTransformField('x', Number(event.target.value))
                    }
                  />
                </label>
                <label>
                  <span>Y</span>
                  <input
                    type="number"
                    step={0.1}
                    value={Number(selectedTransform.y.toFixed(2))}
                    onChange={(event) =>
                      updateSelectedTransformField('y', Number(event.target.value))
                    }
                  />
                </label>
                <label>
                  <span>Z</span>
                  <input
                    type="number"
                    step={0.25}
                    value={Number(selectedTransform.z.toFixed(2))}
                    onChange={(event) =>
                      updateSelectedTransformField('z', Number(event.target.value))
                    }
                  />
                </label>
                <label>
                  <span>Ry°</span>
                  <input
                    type="number"
                    step={15}
                    value={Number((selectedTransform.rotationY ?? 0).toFixed(0))}
                    onChange={(event) =>
                      updateSelectedTransformField('rotationY', Number(event.target.value))
                    }
                  />
                </label>
              </div>

              <div className="cb3d-inspector-actions">
                <button onClick={() => rotatePartBy(selectedPart.id, -ROTATE_STEP)}>
                  <RotateCcw size={13} /> -45°
                </button>
                <button onClick={() => rotatePartBy(selectedPart.id, ROTATE_STEP)}>
                  <RotateCw size={13} /> +45°
                </button>
                <button onClick={duplicateSelectedParts} title="Nhân bản linh kiện (Ctrl+D)">
                  <Copy size={13} /> Nhân bản
                </button>
                <button className="cb3d-danger" onClick={() => deletePartById(selectedPart.id)}>
                  <Trash2 size={13} /> Xóa
                </button>
              </div>

              <div className="cb3d-pin-head">
                <strong>Kết nối dây hiện tại</strong>
                <span className="cb3d-muted">{selectedPartConnections.length} dây</span>
              </div>
              {selectedPartConnections.length === 0 ? (
                <p className="cb3d-muted cb3d-conn-empty">
                  Chưa có dây nối tới linh kiện này. Chọn công cụ Nối dây để đấu chân.
                </p>
              ) : (
                <div className="cb3d-conn-list">
                  {selectedPartConnections.map(({ wire, localPin, peerLabel }) => (
                    <div
                      key={wire.id}
                      className={`cb3d-conn-row ${selectedWireId === wire.id ? 'active' : ''}`}
                    >
                      <button
                        type="button"
                        className="cb3d-conn-select"
                        onClick={() => selectWire(wire.id)}
                        title="Chọn dây này trên bàn 3D"
                      >
                        <span
                          className="cb3d-pin-dot"
                          style={{ background: wire.color ?? DEFAULT_BUILDER_WIRE_COLOR }}
                        />
                        <span className="mono">{localPin}</span>
                        <span>→</span>
                        <span className="cb3d-conn-peer">{peerLabel}</span>
                      </button>
                      <button
                        type="button"
                        className="cb3d-conn-del"
                        onClick={() => deleteWireById(wire.id)}
                        title="Xóa dây"
                        aria-label={`Xóa dây #${wire.id}`}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="cb3d-pin-head">
                <strong>Pin anchor 3D</strong>
                <span className="cb3d-muted">
                  {totalPins} chân · {estimatedPins} ước lượng
                </span>
              </div>
              <div className="cb3d-pin-list">
                {selectedPinRows.map(({ pin, category, confidence, note }) => (
                  <div key={pin.id} className="cb3d-pin-row">
                    <span
                      className="cb3d-pin-dot"
                      style={{ background: BUILDER_PIN_CATEGORY_COLOR[category] }}
                    />
                    <span className="cb3d-pin-name">
                      <strong>{pin.label}</strong>
                      <small className="mono">{pin.id}</small>
                    </span>
                    <span className="cb3d-pin-role">
                      {BUILDER_PIN_CATEGORY_LABEL[category]}
                      <small>{confidence === 'estimated' ? 'tham chiếu' : confidence}</small>
                    </span>
                    {note && <span className="cb3d-pin-note">{note}</span>}
                  </div>
                ))}
                {selectedPinRows.length === 0 && (
                  <p className="cb3d-muted">Linh kiện này không có PinDef trong catalog.</p>
                )}
              </div>

              {selectedModelInfo && (
                <div className="cb3d-model-note">
                  <AlertTriangle size={13} />
                  <span>{selectedModelInfo.notes[0]}</span>
                </div>
              )}
            </div>
          )}
            </>
          )}
        </aside>
      </div>

      <AutoCircuitModal
        open={showAutoDesign}
        catalog={catalog}
        onClose={() => setShowAutoDesign(false)}
        onApplyCircuit={(nextParts, nextWires, summary) => {
          pushHistory()
          setParts(nextParts)
          setWires(nextWires)
          selectPart(null)
          setNotice(summary)
        }}
      />
    </div>
  )
}
