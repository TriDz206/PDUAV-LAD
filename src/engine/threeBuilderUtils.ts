import * as THREE from 'three'
import type {
  HardwareComponent,
  Part3DTransform,
  PinRole,
  PlacedPart,
  Wire,
  WireEndpoint,
} from '../types/lab'
import { getPinAbsolutePosition } from './erc'
import {
  DEFAULT_2D_CENTER_X,
  DEFAULT_2D_CENTER_Y,
  DEFAULT_2D_TO_3D_SCALE,
  normalizePart3DTransform,
} from './threeSceneMath'
import { resolveCatalogType } from './threeRegistry'

/** Nhóm chân dùng để tô màu/ký hiệu trong Builder 3D. */
export type BuilderPinCategory = 'power' | 'gnd' | 'i2c' | 'gpio' | 'function'

export const BUILDER_PIN_CATEGORY_LABEL: Record<BuilderPinCategory, string> = {
  power: 'Nguồn',
  gnd: 'GND',
  i2c: 'I2C',
  gpio: 'GPIO / IO',
  function: 'Chân chức năng',
}

export const BUILDER_PIN_CATEGORY_COLOR: Record<BuilderPinCategory, string> = {
  power: '#f59e0b',
  gnd: '#94a3b8',
  i2c: '#a855f7',
  gpio: '#38bdf8',
  function: '#22c55e',
}

/** Phân loại chân theo PinRole có sẵn của hardwareCatalog (không đổi pinout). */
export function getBuilderPinCategory(role: PinRole): BuilderPinCategory {
  if (role === 'VCC_5V' || role === 'VCC_3V3') return 'power'
  if (role === 'GND') return 'gnd'
  if (role === 'SDA' || role === 'SCL') return 'i2c'
  if (
    role === 'GPIO' ||
    role === 'ADC_INPUT' ||
    role === 'DIGITAL_IN' ||
    role === 'DIGITAL_OUT'
  ) {
    return 'gpio'
  }
  return 'function'
}

/** ID tiếp theo, luôn lớn hơn mọi ID đang có trong state và scene. */
export function getNextBuilderPartId(parts: PlacedPart[], sceneIds: number[] = []): number {
  let max = 0
  for (const part of parts) {
    if (Number.isFinite(part.id) && part.id > max) max = part.id
  }
  for (const id of sceneIds) {
    if (Number.isFinite(id) && id > max) max = id
  }
  return max + 1
}

export interface BuilderWireColor {
  id: string
  label: string
  value: string
}

/** Bảng màu dây kỹ thuật, không tự suy diễn chức năng điện. */
export const BUILDER_WIRE_COLORS: BuilderWireColor[] = [
  { id: 'red', label: 'Đỏ · nguồn dương', value: '#ef4444' },
  { id: 'black', label: 'Đen · GND', value: '#1f2937' },
  { id: 'yellow', label: 'Vàng · tín hiệu', value: '#facc15' },
  { id: 'green', label: 'Xanh lá · tín hiệu', value: '#22c55e' },
  { id: 'blue', label: 'Xanh dương · tín hiệu', value: '#3b82f6' },
  { id: 'white', label: 'Trắng · tín hiệu', value: '#e5e7eb' },
  { id: 'orange', label: 'Cam · tín hiệu', value: '#f97316' },
  { id: 'purple', label: 'Tím · tín hiệu', value: '#a855f7' },
]

export const DEFAULT_BUILDER_WIRE_COLOR = '#f97316'

/** ID dây kế tiếp, độc lập với state và bền vững khi reload project. */
export function getNextBuilderWireId(wires: Wire[]): number {
  let max = 0
  for (const wire of wires) {
    if (Number.isFinite(wire.id) && wire.id > max) max = wire.id
  }
  return max + 1
}

/** Tìm component trong catalog, có xử lý alias type cũ. */
export function findBuilderCatalogComponent(
  catalog: HardwareComponent[],
  type: string,
): HardwareComponent | undefined {
  return (
    catalog.find((component) => component.type === type) ??
    catalog.find(
      (component) => resolveCatalogType(component.type) === resolveCatalogType(type),
    )
  )
}

export function isSameBuilderPin(
  a: Pick<WireEndpoint, 'partId' | 'pinId'>,
  b: Pick<WireEndpoint, 'partId' | 'pinId'>,
): boolean {
  return a.partId === b.partId && a.pinId === b.pinId
}

/** Kiểm tra dây trùng theo cặp part/pin, không phụ thuộc thứ tự đầu A/B. */
export function hasBuilderWireBetween(
  wires: Wire[],
  a: Pick<WireEndpoint, 'partId' | 'pinId'>,
  b: Pick<WireEndpoint, 'partId' | 'pinId'>,
): boolean {
  return wires.some(
    (wire) =>
      (isSameBuilderPin(wire.a, a) && isSameBuilderPin(wire.b, b)) ||
      (isSameBuilderPin(wire.a, b) && isSameBuilderPin(wire.b, a)),
  )
}

/** Tạo endpoint 2D từ part + pin để Circuit Workspace vẽ đúng vị trí. */
export function createBuilderWireEndpoint(
  catalog: HardwareComponent[],
  part: PlacedPart,
  pinId: string,
): WireEndpoint | null {
  const component = findBuilderCatalogComponent(catalog, part.type)
  const pin = component?.pins.find((item) => item.id === pinId)
  if (!pin) return null
  const point = getPinAbsolutePosition(catalog, part, pin)
  return {
    x: point.x,
    y: point.y,
    partId: part.id,
    pinId: pin.id,
    pinLabel: pin.label,
  }
}

export interface CreateBuilderWireParams {
  id: number
  color: string
  catalog: HardwareComponent[]
  partA: PlacedPart
  pinAId: string
  partB: PlacedPart
  pinBId: string
}

/** Tạo Wire tương thích hoàn toàn với state wires hiện có của Circuit Workspace. */
export function createBuilderWire({
  id,
  color,
  catalog,
  partA,
  pinAId,
  partB,
  pinBId,
}: CreateBuilderWireParams): Wire | null {
  const a = createBuilderWireEndpoint(catalog, partA, pinAId)
  const b = createBuilderWireEndpoint(catalog, partB, pinBId)
  if (!a || !b) return null

  return {
    id,
    color,
    a,
    b,
    style: 'curve3d',
    status: 'connected',
  }
}

/** Chuyển point trên mặt bàn sang transform snap theo lưới. */
export function snapBuilderPoint(
  x: number,
  z: number,
  step: number,
  enabled: boolean,
): { x: number; z: number } {
  if (!enabled || step <= 0) return { x, z }
  return {
    x: Math.round(x / step) * step,
    z: Math.round(z / step) * step,
  }
}

/**
 * Tìm vị trí trống gần tâm bàn nhất.
 * Chỉ dùng khi người dùng nhấp vào palette (không kéo), để các lần thêm không chồng lên nhau.
 */
export function findFreeBuilderPlacement(
  transforms: Part3DTransform[],
  bounds = { x: 9, z: 6 },
): THREE.Vector3 {
  const minDistance = 1.6
  const candidates: Array<{ x: number; z: number }> = []

  for (let z = -bounds.z; z <= bounds.z; z += 1) {
    for (let x = -bounds.x; x <= bounds.x; x += 1) {
      candidates.push({ x, z })
    }
  }

  candidates.sort((a, b) => {
    const da = a.x * a.x + a.z * a.z
    const db = b.x * b.x + b.z * b.z
    return da - db || a.z - b.z || a.x - b.x
  })

  for (const candidate of candidates) {
    const occupied = transforms.some(
      (t) => Math.hypot(t.x - candidate.x, t.z - candidate.z) < minDistance,
    )
    if (!occupied) return new THREE.Vector3(candidate.x, 0.12, candidate.z)
  }

  return new THREE.Vector3(0, 0.12, 0)
}

/**
 * Giữ layout 2D và 3D đồng bộ: pos3d là nguồn chính, x/y/rotation được suy ngược lại
 * bằng cùng tỉ lệ với `derivePart3DTransformFrom2D`.
 */
export function applyBuilderTransformToPart(
  part: PlacedPart,
  transform: Part3DTransform,
): PlacedPart {
  const normalized = normalizePart3DTransform(transform)
  return {
    ...part,
    x: normalized.x / DEFAULT_2D_TO_3D_SCALE + DEFAULT_2D_CENTER_X,
    y: normalized.z / DEFAULT_2D_TO_3D_SCALE + DEFAULT_2D_CENTER_Y,
    rotation: normalized.rotationY,
    pos3d: normalized,
  }
}

/** Tạo PlacedPart mới từ một component thật của hardwareCatalog. */
export function createBuilderPlacedPart(
  component: HardwareComponent,
  id: number,
  transform: Part3DTransform,
): PlacedPart {
  return applyBuilderTransformToPart(
    {
      id,
      type: component.type,
      name: component.name,
      model: component.model,
      x: 0,
      y: 0,
      rotation: 0,
      pins: component.pins.length,
    },
    transform,
  )
}
