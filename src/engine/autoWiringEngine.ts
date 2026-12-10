import { findComponentByType } from '../data/hardwareCatalog'
import type {
  ErcIssue,
  HardwareComponent,
  Part3DTransform,
  PlacedPart,
  Wire,
} from '../types/lab'
import { getPinAbsolutePosition, runCircuitErc } from './erc'
import { normalizeProjectWires, resolveEndpointNode } from './wiring'
import { planCircuitFromRequest, type CircuitPlan, type PlannedComponent } from './circuitPlanner'
import { mapCircuitPins, type PinAssignment, type PinMappingResult } from './pinMappingEngine'

/* ==========================================================================
   Phase 1 · Automatic Wiring Engine & Phase 1 Orchestrator
   --------------------------------------------------------------------------
   Chuyển đổi kết quả từ `CircuitPlanner` + `PinMappingEngine` thành:
   - Danh sách `PlacedPart[]` có tọa độ 2D và `pos3d` đồng bộ cho cả 2D/3D.
   - Danh sách `Wire[]` thực tế, chuẩn hóa qua `normalizeProjectWires()`
     (tái sử dụng 100% `wiring.ts` và `erc.ts`, không tạo wiring engine trùng).
   - Danh sách Net điện (`AutoWireNet[]`) phục vụ phân tích topology.
   - Kiểm tra trùng dây, tự nối vòng (self-loop), đầu dây sai và chạy gate ERC.
   - Dây tạo ra là `Wire` tiêu chuẩn nên người dùng có thể kéo bend, đổi màu,
     sửa hoặc xóa trực tiếp trên cả 2D và 3D.
   ========================================================================== */

export interface AutoWireNet {
  name: string
  voltage: string
  endpoints: Array<{ partId: number; partName: string; pinId: string; pinLabel: string; node: string }>
  wireIds: number[]
}

export interface AutoWireIssue {
  code: 'DUPLICATE_WIRE' | 'SELF_LOOP' | 'PIN_MISSING'
  message: string
}

export interface AutoWireResult {
  parts: PlacedPart[]
  wires: Wire[]
  nets: AutoWireNet[]
  skippedWires: AutoWireIssue[]
  ercIssues: ErcIssue[]
  ercSummary: {
    errors: number
    warnings: number
    info: number
    passed: boolean
  }
}

export interface AutoCircuitDesignResult {
  plan: CircuitPlan
  mapping: PinMappingResult
  wiring: AutoWireResult
}

export interface AutoDesignOptions {
  /** ID khởi đầu cho linh kiện mới (mặc định 1001). */
  startPartId?: number
  /** ID khởi đầu cho dây mới (mặc định 2001). */
  startWireId?: number
  /** Tùy chọn chèn thêm vào sơ đồ hiện có thay vì thay thế toàn bộ. */
  existingParts?: PlacedPart[]
  existingWires?: Wire[]
}

const LAYOUT_2D_CENTER_X = 400
const LAYOUT_2D_CENTER_Y = 300
const LAYOUT_2D_TO_3D_SCALE = 0.02
const LAYOUT_3D_Y = 0.12

function buildSyncPos3D(x2d: number, y2d: number): Part3DTransform {
  return {
    x: Number(((x2d - LAYOUT_2D_CENTER_X) * LAYOUT_2D_TO_3D_SCALE).toFixed(3)),
    y: LAYOUT_3D_Y,
    z: Number(((y2d - LAYOUT_2D_CENTER_Y) * LAYOUT_2D_TO_3D_SCALE).toFixed(3)),
    rotationX: 0,
    rotationY: 0,
    rotationZ: 0,
  }
}

/**
 * Bố trí linh kiện tự động không chồng lấn trên cả canvas 2D và mặt bàn 3D.
 */
function layoutPlannedComponents(
  planned: PlannedComponent[],
  catalog: HardwareComponent[],
  startPartId: number,
): { parts: PlacedPart[]; partByRefId: Map<string, PlacedPart> } {
  const parts: PlacedPart[] = []
  const partByRefId = new Map<string, PlacedPart>()
  let nextId = startPartId

  const controllers = planned.filter((c) => c.role === 'controller' || c.role === 'shield')
  const topPeripherals = planned.filter((c) => c.role === 'display' || c.role === 'input')
  const rightPeripherals = planned.filter((c) => c.role === 'actuator' || c.role === 'passive')
  const bottomPeripherals = planned.filter((c) => c.role === 'sensor' || c.role === 'power')

  const placeAt = (comp: PlannedComponent, x: number, y: number) => {
    const def = findComponentByType(catalog, comp.catalogType)
    const placed: PlacedPart = {
      id: nextId++,
      type: comp.catalogType,
      name: comp.name,
      model: comp.model,
      x,
      y,
      rotation: 0,
      pins: def?.pins.length ?? 0,
      pos3d: buildSyncPos3D(x, y),
    }
    parts.push(placed)
    partByRefId.set(comp.refId, placed)
  }

  // Hàng giữa: MCU & Shield (nếu có)
  controllers.forEach((comp, idx) => {
    placeAt(comp, 160 + idx * 260, 240)
  })

  // Hàng trên: LCD, Keypad, Nút nhấn
  topPeripherals.forEach((comp, idx) => {
    placeAt(comp, 180 + idx * 230, 50)
  })

  // Cột phải: Điện trở + LED / Relay (xếp theo cặp rõ đường dây nối tiếp)
  rightPeripherals.forEach((comp, idx) => {
    const col = idx % 2
    const row = Math.floor(idx / 2)
    placeAt(comp, 500 + col * 175, 210 + row * 140)
  })

  // Hàng dưới: Cảm biến (BH1750, DHT22, MKE-S02, RTC, Pot)
  bottomPeripherals.forEach((comp, idx) => {
    placeAt(comp, 160 + idx * 185, 455)
  })

  return { parts, partByRefId }
}

/**
 * Tạo dây nối thực tế từ `PinMappingResult`, tái sử dụng toàn bộ `wiring.ts` và `erc.ts`.
 */
export function generateAutoWiredCircuit(
  plan: CircuitPlan,
  mapping: PinMappingResult,
  catalog: HardwareComponent[],
  options: AutoDesignOptions = {},
): AutoWireResult {
  const existingParts = options.existingParts ?? []
  const existingWires = options.existingWires ?? []

  const maxExistingPartId = existingParts.reduce((max, p) => Math.max(max, p.id), 0)
  const maxExistingWireId = existingWires.reduce((max, w) => Math.max(max, w.id), 0)
  const startPartId = options.startPartId ?? Math.max(1001, maxExistingPartId + 1)
  const startWireId = options.startWireId ?? Math.max(2001, maxExistingWireId + 1)

  const { parts: newParts, partByRefId } = layoutPlannedComponents(
    plan.components,
    catalog,
    startPartId,
  )
  const allParts = [...existingParts, ...newParts]

  const wires: Wire[] = [...existingWires]
  const skippedWires: AutoWireIssue[] = []
  const wirePairKeys = new Set<string>()
  const netMap = new Map<string, AutoWireNet>()

  // Đánh dấu trước các cặp dây hiện có để tránh nối trùng
  for (const w of existingWires) {
    const nodeA = resolveEndpointNode(catalog, allParts, w.a)
    const nodeB = resolveEndpointNode(catalog, allParts, w.b)
    const key = nodeA < nodeB ? `${nodeA}|${nodeB}` : `${nodeB}|${nodeA}`
    wirePairKeys.add(key)
  }

  let nextWireId = startWireId

  const registerNetEndpoint = (
    assignment: PinAssignment,
    part: PlacedPart,
    pinId: string,
    pinLabel: string,
    node: string,
    wireId: number,
  ) => {
    let net = netMap.get(assignment.netName)
    if (!net) {
      net = {
        name: assignment.netName,
        voltage: assignment.voltage,
        endpoints: [],
        wireIds: [],
      }
      netMap.set(assignment.netName, net)
    }
    if (!net.endpoints.some((ep) => ep.node === node)) {
      net.endpoints.push({
        partId: part.id,
        partName: part.name,
        pinId,
        pinLabel,
        node,
      })
    }
    if (!net.wireIds.includes(wireId)) {
      net.wireIds.push(wireId)
    }
  }

  for (const assignment of mapping.assignments) {
    const fromPart = partByRefId.get(assignment.fromRefId)
    const toPart = partByRefId.get(assignment.toRefId)
    if (!fromPart || !toPart) {
      skippedWires.push({
        code: 'PIN_MISSING',
        message: `Không tìm thấy linh kiện đích/nguồn cho kết nối ${assignment.note}.`,
      })
      continue
    }

    const fromDef = findComponentByType(catalog, fromPart.type)
    const toDef = findComponentByType(catalog, toPart.type)
    const fromPin = fromDef?.pins.find((p) => p.id === assignment.fromPinId)
    const toPin = toDef?.pins.find((p) => p.id === assignment.toPinId)

    if (!fromPin || !toPin) {
      skippedWires.push({
        code: 'PIN_MISSING',
        message: `Chân ${assignment.fromPinId} hoặc ${assignment.toPinId} không tồn tại trong catalog.`,
      })
      continue
    }

    const posA = getPinAbsolutePosition(catalog, fromPart, fromPin)
    const posB = getPinAbsolutePosition(catalog, toPart, toPin)

    const epA = {
      x: posA.x,
      y: posA.y,
      partId: fromPart.id,
      pinId: fromPin.id,
      pinLabel: fromPin.label,
    }
    const epB = {
      x: posB.x,
      y: posB.y,
      partId: toPart.id,
      pinId: toPin.id,
      pinLabel: toPin.label,
    }

    const nodeA = resolveEndpointNode(catalog, allParts, epA)
    const nodeB = resolveEndpointNode(catalog, allParts, epB)

    if (nodeA === nodeB) {
      skippedWires.push({
        code: 'SELF_LOOP',
        message: `Bỏ qua dây tự nối vào cùng một chân (${fromPart.name}.${fromPin.label}).`,
      })
      continue
    }

    const pairKey = nodeA < nodeB ? `${nodeA}|${nodeB}` : `${nodeB}|${nodeA}`
    if (wirePairKeys.has(pairKey)) {
      skippedWires.push({
        code: 'DUPLICATE_WIRE',
        message: `Bỏ qua dây trùng giữa ${fromPart.name}.${fromPin.label} và ${toPart.name}.${toPin.label}.`,
      })
      continue
    }

    wirePairKeys.add(pairKey)
    const wireId = nextWireId++
    wires.push({
      id: wireId,
      color: assignment.color,
      a: epA,
      b: epB,
      style: 'curve3d',
      status: 'connected',
    })

    registerNetEndpoint(assignment, fromPart, fromPin.id, fromPin.label, nodeA, wireId)
    registerNetEndpoint(assignment, toPart, toPin.id, toPin.label, nodeB, wireId)
  }

  // Chuẩn hóa toàn bộ dây qua engine wiring.ts chung duy nhất
  const normalizedWires = normalizeProjectWires(catalog, allParts, wires)

  // Chạy cổng kiểm tra ERC thực tế
  const ercIssues = runCircuitErc(catalog, allParts, normalizedWires)
  const errors = ercIssues.filter((i) => i.severity === 'error').length
  const warnings = ercIssues.filter((i) => i.severity === 'warning').length
  const info = ercIssues.filter((i) => i.severity === 'info').length

  return {
    parts: allParts,
    wires: normalizedWires,
    nets: Array.from(netMap.values()),
    skippedWires,
    ercIssues,
    ercSummary: {
      errors,
      warnings,
      info,
      passed: errors === 0 && warnings === 0,
    },
  }
}

/**
 * Pipeline tổng hợp Giai đoạn 1:
 * Yêu cầu tiếng Việt → Circuit Planner → Pin Mapping Engine → Automatic Wiring → ERC.
 */
export function autoDesignCircuitFromRequest(
  request: string,
  catalog: HardwareComponent[],
  options: AutoDesignOptions = {},
): AutoCircuitDesignResult {
  const plan = planCircuitFromRequest(request, catalog)
  const mapping = mapCircuitPins(plan, catalog)
  const wiring = generateAutoWiredCircuit(plan, mapping, catalog, options)
  return { plan, mapping, wiring }
}
