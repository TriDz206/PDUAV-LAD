import { findComponentByType } from '../data/hardwareCatalog'
import { getPinAbsolutePosition } from './erc'
import {
  breadboardHoleNodeForHole,
  resolveBreadboardHole,
  type BreadboardHole,
} from './breadboard'
import type {
  HardwareComponent,
  PlacedPart,
  Wire,
  WireBend,
  WireEndpoint,
} from '../types/lab'

/* ==========================================================================
   Shared 2D wire geometry
   --------------------------------------------------------------------------
   Module này là nguồn duy nhất để:
   - phân giải endpoint partId+pinId / partId+holeId thành tọa độ;
   - định tuyến dây vuông góc 90°;
   - chuẩn hóa project cũ (dây chỉ có tọa độ hoặc nhãn BB(col,row)).
   ========================================================================== */

export const DEFAULT_WIRE_COLOR = '#e8a33d'

export interface WirePoint {
  x: number
  y: number
}

export interface ResolvedEndpointPosition extends WirePoint {
  hole?: BreadboardHole
  anchored: boolean
}

function finite(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export function getPartById(parts: PlacedPart[], partId: number | undefined): PlacedPart | undefined {
  if (partId === undefined) return undefined
  return parts.find((part) => part.id === partId)
}

function findCatalogPin(
  catalog: HardwareComponent[],
  part: PlacedPart,
  endpoint: WireEndpoint,
) {
  const def = findComponentByType(catalog, part.type)
  if (!def) return undefined
  if (endpoint.pinId) {
    const byId = def.pins.find((pin) => pin.id === endpoint.pinId)
    if (byId) return byId
  }
  if (endpoint.pinLabel) {
    return def.pins.find((pin) => pin.label === endpoint.pinLabel)
  }
  return undefined
}

/**
 * Phân giải vị trí endpoint theo tham chiếu linh kiện/chân/lỗ.
 * Nếu không phân giải được, trả về tọa độ đã lưu để dây cũ vẫn hiển thị.
 */
export function resolveEndpointPosition(
  catalog: HardwareComponent[],
  parts: PlacedPart[],
  endpoint: WireEndpoint,
): ResolvedEndpointPosition {
  const part = getPartById(parts, endpoint.partId)

  if (part) {
    if (part.type === 'breadboard') {
      const hole = resolveBreadboardHole(
        part,
        endpoint.holeId,
        endpoint.pinLabel,
        endpoint.x,
        endpoint.y,
      )
      if (hole) return { x: hole.x, y: hole.y, hole, anchored: true }
    } else {
      const pin = findCatalogPin(catalog, part, endpoint)
      if (pin) {
        const pos = getPinAbsolutePosition(catalog, part, pin)
        return { x: pos.x, y: pos.y, anchored: true }
      }
    }
  }

  return { x: finite(endpoint.x), y: finite(endpoint.y), anchored: false }
}

/**
 * Danh tính logic của endpoint, dùng để chặn dây tự nối và kiểm tra trùng.
 * Giữ tương thích với node ERC: pin:<partId>:<pinId>, bb:<partId>:<group>,
 * pt:<x>:<y> cho dây chỉ có tọa độ.
 */
export function resolveEndpointNode(
  catalog: HardwareComponent[],
  parts: PlacedPart[],
  endpoint: WireEndpoint,
): string {
  const part = getPartById(parts, endpoint.partId)

  if (part) {
    if (part.type === 'breadboard') {
      const hole = resolveBreadboardHole(
        part,
        endpoint.holeId,
        endpoint.pinLabel,
        endpoint.x,
        endpoint.y,
      )
      if (hole) return breadboardHoleNodeForHole(part.id, hole)
    } else {
      const pin = findCatalogPin(catalog, part, endpoint)
      if (pin) return `pin:${part.id}:${pin.id}`
    }
  }

  return `pt:${Math.round(finite(endpoint.x))}:${Math.round(finite(endpoint.y))}`
}

/** true nếu endpoint được neo vào chân/lỗ thật. */
export function isEndpointAnchored(
  catalog: HardwareComponent[],
  parts: PlacedPart[],
  endpoint: WireEndpoint,
): boolean {
  return resolveEndpointPosition(catalog, parts, endpoint).anchored
}

function dedupePoints(points: WirePoint[]): WirePoint[] {
  const result: WirePoint[] = []
  for (const point of points) {
    const previous = result[result.length - 1]
    if (!previous || previous.x !== point.x || previous.y !== point.y) {
      result.push(point)
    }
  }
  return result
}

/**
 * Sinh đường đi vuông góc. Không có bend: dùng dogleg giữa (Z) hoặc thẳng.
 * Có bend: nối tuần tự a → bend… → b, mỗi đoạn chèn thêm một góc 90°.
 */
export function buildOrthogonalPath(
  a: WirePoint,
  b: WirePoint,
  bends: WirePoint[] = [],
): WirePoint[] {
  const validBends = bends.filter(
    (bend) => Number.isFinite(bend.x) && Number.isFinite(bend.y),
  )

  if (validBends.length === 0) {
    if (a.x === b.x || a.y === b.y) return dedupePoints([a, b])
    const midX = Math.round((a.x + b.x) / 2)
    return dedupePoints([
      a,
      { x: midX, y: a.y },
      { x: midX, y: b.y },
      b,
    ])
  }

  const points = [a, ...validBends, b]
  const path: WirePoint[] = [a]
  for (let index = 1; index < points.length; index += 1) {
    const previous = path[path.length - 1]
    const next = points[index]
    if (previous.x !== next.x && previous.y !== next.y) {
      // Đi ngang trước rồi rẽ dọc để mọi đoạn đều 0°/90°.
      path.push({ x: next.x, y: previous.y })
    }
    path.push(next)
  }
  return dedupePoints(path)
}

/** Đường đi hiện tại của một dây, luôn theo vị trí part/pin/hole mới nhất. */
export function getWirePath(
  catalog: HardwareComponent[],
  parts: PlacedPart[],
  wire: Wire,
): WirePoint[] {
  const a = resolveEndpointPosition(catalog, parts, wire.a)
  const b = resolveEndpointPosition(catalog, parts, wire.b)
  return buildOrthogonalPath(a, b, wire.bends ?? [])
}

export function wirePathToSvgPoints(points: WirePoint[]): string {
  return points.map((point) => `${point.x},${point.y}`).join(' ')
}

/** Trung điểm theo chiều dài đường đi, dùng cho tay nắm tạo bend. */
export function getPathMidpoint(points: WirePoint[]): WirePoint {
  if (points.length === 0) return { x: 0, y: 0 }
  if (points.length === 1) return points[0]

  const segments: Array<{ from: WirePoint; to: WirePoint; length: number }> = []
  let total = 0
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1]
    const to = points[index]
    const length = Math.hypot(to.x - from.x, to.y - from.y)
    segments.push({ from, to, length })
    total += length
  }

  if (total === 0) return points[0]
  let remaining = total / 2
  for (const segment of segments) {
    if (remaining <= segment.length) {
      const ratio = segment.length === 0 ? 0 : remaining / segment.length
      return {
        x: segment.from.x + (segment.to.x - segment.from.x) * ratio,
        y: segment.from.y + (segment.to.y - segment.from.y) * ratio,
      }
    }
    remaining -= segment.length
  }
  return points[points.length - 1]
}

function sanitizeBends(bends: WireBend[] | undefined): WireBend[] | undefined {
  if (!Array.isArray(bends)) return undefined
  const cleaned = bends
    .filter((bend) => Number.isFinite(bend?.x) && Number.isFinite(bend?.y))
    .map((bend) => ({ x: bend.x, y: bend.y }))
  return cleaned.length > 0 ? cleaned : undefined
}

/**
 * Chuẩn hóa endpoint khi mở project:
 * - gắn pinId/pinLabel thật nếu tìm được và cập nhật tọa độ;
 * - chuyển nhãn BB(col,row) cũ sang holeId ổn định;
 * - giữ nguyên dây chỉ có tọa độ để không làm mất dữ liệu cũ.
 */
export function normalizeWireEndpoint(
  catalog: HardwareComponent[],
  parts: PlacedPart[],
  endpoint: WireEndpoint,
): WireEndpoint {
  const normalized: WireEndpoint = {
    ...endpoint,
    x: finite(endpoint.x),
    y: finite(endpoint.y),
  }
  const part = getPartById(parts, endpoint.partId)

  if (!part) return normalized

  if (part.type === 'breadboard') {
    const hole = resolveBreadboardHole(
      part,
      endpoint.holeId,
      endpoint.pinLabel,
      endpoint.x,
      endpoint.y,
    )
    if (hole) {
      return {
        ...normalized,
        partId: part.id,
        holeId: hole.id,
        pinLabel: hole.label,
        x: hole.x,
        y: hole.y,
      }
    }
    return normalized
  }

  const pin = findCatalogPin(catalog, part, endpoint)
  if (!pin) return normalized

  const position = getPinAbsolutePosition(catalog, part, pin)
  return {
    ...normalized,
    partId: part.id,
    pinId: pin.id,
    pinLabel: pin.label,
    x: position.x,
    y: position.y,
  }
}

export function normalizeWire(
  catalog: HardwareComponent[],
  parts: PlacedPart[],
  wire: Wire,
  fallbackId = 0,
): Wire {
  return {
    ...wire,
    id: Number.isFinite(wire.id) ? wire.id : fallbackId,
    color: wire.color || DEFAULT_WIRE_COLOR,
    a: normalizeWireEndpoint(catalog, parts, wire.a),
    b: normalizeWireEndpoint(catalog, parts, wire.b),
    bends: sanitizeBends(wire.bends),
  }
}

/** Chuẩn hóa toàn bộ wires của project cũ/mới mà không đổi số lượng dây. */
export function normalizeProjectWires(
  catalog: HardwareComponent[],
  parts: PlacedPart[],
  wires: Wire[],
): Wire[] {
  return wires.map((wire, index) => normalizeWire(catalog, parts, wire, index + 1))
}
