import * as THREE from 'three'
import type {
  HardwareComponent,
  Part3DTransform,
  PlacedPart,
  Wire,
  WireDisplayStyle,
} from '../types/lab'
import type { ComponentModelBuild, ModelPinAnchor } from './threeModelTypes'
import { buildComponentModel } from './threeRegistry'
import {
  applyPart3DTransform,
  localPointToWorld,
  normalizePart3DTransform,
  resolvePart3DTransform,
} from './threeSceneMath'

export interface ThreeCircuitSceneOptions {
  /** Bán kính ống dây 3D. */
  wireRadius?: number
  /** Số đoạn cong của ống dây. */
  wireSegments?: number
  /** Màu dây mặc định khi Wire không khai báo màu. */
  wireColor?: string
}

export interface ConnectPinsOptions {
  wireId?: number
  color?: string
  style?: WireDisplayStyle
}

export interface BuildWireMeshOptions {
  wireId?: number
  style?: WireDisplayStyle
  archHeight?: number
  /** Dây preview dùng material trong suốt và không tham gia raycast. */
  preview?: boolean
  /** Dây đang được chọn, tăng nhẹ độ sáng để dễ nhận biết. */
  selected?: boolean
}

export interface ThreeCircuitPartEntry {
  part: PlacedPart
  model: ComponentModelBuild
  transform: Part3DTransform
}

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return
    object.geometry.dispose()
    const materials = Array.isArray(object.material) ? object.material : [object.material]
    for (const material of materials) {
      const materialWithMap = material as THREE.Material & { map?: THREE.Texture | null }
      materialWithMap.map?.dispose()
      material.dispose()
    }
  })
}

/**
 * API quản lý mạch 3D ở tầng scene, KHÔNG phụ thuộc React/UI.
 *
 * Giai đoạn 1 chỉ cung cấp nền tảng:
 * - thêm/xóa/di chuyển/xoay part
 * - lấy vị trí chân 3D
 * - dựng dây nối giữa hai chân
 *
 * Giai đoạn 2 có thể dùng trực tiếp class này cho palette, raycast và kéo thả.
 */
export class ThreeCircuitScene {
  readonly root = new THREE.Group()
  readonly partsRoot = new THREE.Group()
  readonly wiresRoot = new THREE.Group()

  private readonly entries = new Map<number, ThreeCircuitPartEntry>()
  private readonly wireMeshes = new Map<number, THREE.Mesh>()
  private readonly wireRadius: number
  private readonly wireSegments: number
  private readonly defaultWireColor: string

  private logicalWires: Wire[] = []
  private unresolvedWireIds: number[] = []

  constructor(scene: THREE.Scene, options: ThreeCircuitSceneOptions = {}) {
    this.wireRadius = options.wireRadius ?? 0.035
    this.wireSegments = options.wireSegments ?? 24
    this.defaultWireColor = options.wireColor ?? '#e8a33d'

    this.root.name = 'PDUAV_3D_CIRCUIT'
    this.partsRoot.name = 'PDUAV_3D_PARTS'
    this.wiresRoot.name = 'PDUAV_3D_WIRES'
    this.root.add(this.partsRoot, this.wiresRoot)
    scene.add(this.root)
  }

  /** Thêm một part vào scene. Trả về entry hoặc null nếu type chưa có model. */
  addPart(part: PlacedPart, component?: HardwareComponent): ThreeCircuitPartEntry | null {
    if (this.entries.has(part.id)) {
      this.removePart(part.id)
    }

    const model = buildComponentModel(part.type, component)
    if (!model) return null

    const transform = resolvePart3DTransform(part)
    applyPart3DTransform(model.group, transform)
    model.group.userData.pduavPartId = part.id
    model.group.userData.pduavCatalogType = model.catalogType
    model.group.traverse((child) => {
      child.userData.pduavPartId = part.id
    })

    this.partsRoot.add(model.group)
    const entry: ThreeCircuitPartEntry = { part, model, transform }
    this.entries.set(part.id, entry)
    this.rebuildWires()
    return entry
  }

  /** Xóa part và toàn bộ mesh của nó. */
  removePart(partId: number): boolean {
    const entry = this.entries.get(partId)
    if (!entry) return false

    this.partsRoot.remove(entry.model.group)
    disposeObject3D(entry.model.group)
    this.entries.delete(partId)
    this.rebuildWires()
    return true
  }

  /** Di chuyển part theo tọa độ world. */
  movePart(
    partId: number,
    position: Partial<Pick<Part3DTransform, 'x' | 'y' | 'z'>> | THREE.Vector3,
  ): boolean {
    const patch =
      position instanceof THREE.Vector3
        ? { x: position.x, y: position.y, z: position.z }
        : position
    return this.updatePartTransform(partId, patch)
  }

  /** Xoay part theo độ (degree). */
  rotatePart(
    partId: number,
    rotation: Partial<
      Pick<Part3DTransform, 'rotationX' | 'rotationY' | 'rotationZ'>
    >,
  ): boolean {
    return this.updatePartTransform(partId, rotation)
  }

  /** Cập nhật một phần transform của part; các trường không truyền được giữ nguyên. */
  updatePartTransform(
    partId: number,
    patch: Partial<Part3DTransform>,
  ): boolean {
    const entry = this.entries.get(partId)
    if (!entry) return false

    const current = entry.transform
    entry.transform = normalizePart3DTransform({
      x: patch.x ?? current.x,
      y: patch.y ?? current.y,
      z: patch.z ?? current.z,
      rotationX: patch.rotationX ?? current.rotationX,
      rotationY: patch.rotationY ?? current.rotationY,
      rotationZ: patch.rotationZ ?? current.rotationZ,
    })

    applyPart3DTransform(entry.model.group, entry.transform)
    this.rebuildWires()
    return true
  }

  getPartTransform(partId: number): Part3DTransform | null {
    const entry = this.entries.get(partId)
    return entry ? { ...entry.transform } : null
  }

  getPartEntry(partId: number): ThreeCircuitPartEntry | null {
    return this.entries.get(partId) ?? null
  }

  getPartObject(partId: number): THREE.Group | null {
    return this.entries.get(partId)?.model.group ?? null
  }

  getPartIds(): number[] {
    return Array.from(this.entries.keys())
  }

  getComponentModel(partId: number): ComponentModelBuild | null {
    return this.entries.get(partId)?.model ?? null
  }

  /** Lấy vị trí world của một chân. Trả về null nếu part/chân chưa xác định. */
  getPinWorldPosition(partId: number, pinId: string): THREE.Vector3 | null {
    const entry = this.entries.get(partId)
    if (!entry) return null

    const anchor = entry.model.pinAnchors[pinId]
    if (!anchor || anchor.confidence === 'unknown') return null

    return localPointToWorld(anchor.position, entry.transform)
  }

  /** Lấy anchor cục bộ + vị trí world của chân (nếu có). */
  getPinAnchor(
    partId: number,
    pinId: string,
  ): { anchor: ModelPinAnchor; worldPosition: THREE.Vector3 } | null {
    const entry = this.entries.get(partId)
    if (!entry) return null

    const anchor = entry.model.pinAnchors[pinId]
    if (!anchor || anchor.confidence === 'unknown') return null

    return {
      anchor: { ...anchor, position: anchor.position.clone() },
      worldPosition: localPointToWorld(anchor.position, entry.transform),
    }
  }

  /**
   * Dựng một ống dây cong giữa hai điểm world. Mesh được gắn vào wiresRoot.
   * Dùng cubic bezier nâng lên khỏi mặt bàn và lệch ngang theo wireId để nhiều dây
   * không chồng khít lên nhau; dây preview dùng material trong suốt, không depthWrite.
   */
  buildWireMesh(
    from: THREE.Vector3,
    to: THREE.Vector3,
    color: string = this.defaultWireColor,
    options: BuildWireMeshOptions = {},
  ): THREE.Mesh {
    const start = from.clone()
    const end = to.clone()
    const distance = start.distanceTo(end)
    const direction = end.clone().sub(start)
    const side = new THREE.Vector3(-direction.z, 0, direction.x)
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0)
    side.normalize()

    const seed = typeof options.wireId === 'number' ? options.wireId : 0
    const lateralSeed = ((seed * 37) % 11) / 10 - 0.5
    const lateral = side.multiplyScalar(
      lateralSeed * Math.min(0.9, Math.max(0.2, distance * 0.09)),
    )
    const style = options.style ?? 'curve3d'
    const defaultRise = Math.min(2.2, 0.45 + distance * 0.17)
    const rise =
      typeof options.archHeight === 'number' && Number.isFinite(options.archHeight)
        ? Math.min(3.2, Math.max(0.15, options.archHeight))
        : style === 'flat3d'
          ? 0.22
          : defaultRise

    let curve: THREE.Curve<THREE.Vector3>
    if (style === 'orthogonal3d') {
      const topY = Math.max(start.y, end.y) + rise
      const midX = (start.x + end.x) / 2 + lateral.x * 0.6
      const p1 = new THREE.Vector3(start.x, topY, start.z)
      const p2 = new THREE.Vector3(midX, topY, start.z)
      const p3 = new THREE.Vector3(midX, topY, end.z)
      const p4 = new THREE.Vector3(end.x, topY, end.z)
      const path = new THREE.CurvePath<THREE.Vector3>()
      path.add(new THREE.LineCurve3(start, p1))
      path.add(new THREE.LineCurve3(p1, p2))
      path.add(new THREE.LineCurve3(p2, p3))
      path.add(new THREE.LineCurve3(p3, p4))
      path.add(new THREE.LineCurve3(p4, end))
      curve = path
    } else if (style === 'flat3d') {
      const mid = start.clone().lerp(end, 0.5)
      mid.y = Math.max(start.y, end.y) + rise
      mid.add(lateral.multiplyScalar(0.35))
      curve = new THREE.QuadraticBezierCurve3(start, mid, end)
    } else {
      const controlA = start.clone().lerp(end, 0.28)
      controlA.y += rise
      controlA.add(lateral)
      const controlB = start.clone().lerp(end, 0.72)
      controlB.y += rise
      controlB.add(lateral)
      curve = new THREE.CubicBezierCurve3(start, controlA, controlB, end)
    }

    const geometry = new THREE.TubeGeometry(
      curve,
      style === 'orthogonal3d' ? 40 : this.wireSegments,
      this.wireRadius * (options.preview ? 0.8 : 1),
      8,
      false,
    )
    const material = new THREE.MeshStandardMaterial({
      color,
      roughness: options.preview ? 0.32 : 0.42,
      metalness: 0.05,
      transparent: options.preview === true,
      opacity: options.preview ? 0.72 : 1,
      depthWrite: options.preview !== true,
      emissive: new THREE.Color(color),
      emissiveIntensity: options.preview ? 0.35 : options.selected ? 0.3 : 0.08,
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.userData.pduavKind = 'wire'
    mesh.userData.pduavPreview = options.preview === true
    if (typeof options.wireId === 'number') mesh.userData.pduavWireId = options.wireId
    this.wiresRoot.add(mesh)
    return mesh
  }

  /** Nối trực tiếp hai chân và trả về mesh dây. */
  connectPins(
    partAId: number,
    pinAId: string,
    partBId: number,
    pinBId: string,
    options: ConnectPinsOptions = {},
  ): THREE.Mesh | null {
    const a = this.getPinWorldPosition(partAId, pinAId)
    const b = this.getPinWorldPosition(partBId, pinBId)
    if (!a || !b) return null

    const mesh = this.buildWireMesh(a, b, options.color ?? this.defaultWireColor, {
      wireId: options.wireId,
      style: options.style,
    })

    if (typeof options.wireId === 'number') {
      const existing = this.wireMeshes.get(options.wireId)
      if (existing) this.removeWireMesh(existing)
      this.wireMeshes.set(options.wireId, mesh)
      mesh.userData.pduavWireId = options.wireId
    }

    return mesh
  }

  /**
   * Đồng bộ danh sách Wire logic sang mesh 3D.
   * Wire không có partId/pinId hoặc trỏ tới chân chưa xác định sẽ nằm trong `unresolvedWireIds`.
   */
  setWires(wires: Wire[]): void {
    this.logicalWires = wires.map((wire) => ({
      ...wire,
      a: { ...wire.a },
      b: { ...wire.b },
    }))
    this.rebuildWires()
  }

  refreshWires(): void {
    this.rebuildWires()
  }

  removeWire(wireId: number): boolean {
    const mesh = this.wireMeshes.get(wireId)
    if (!mesh) return false
    this.removeWireMesh(mesh)
    this.wireMeshes.delete(wireId)
    this.logicalWires = this.logicalWires.filter((wire) => wire.id !== wireId)
    return true
  }

  clearWires(): void {
    this.logicalWires = []
    this.unresolvedWireIds = []
    this.clearWireMeshes()
  }

  getUnresolvedWireIds(): number[] {
    return [...this.unresolvedWireIds]
  }

  getWireMesh(wireId: number): THREE.Mesh | null {
    return this.wireMeshes.get(wireId) ?? null
  }

  /** Danh sách object nên đưa vào Raycaster (part + dây). */
  getRaycastTargets(): THREE.Object3D[] {
    const targets: THREE.Object3D[] = []
    for (const entry of this.entries.values()) {
      targets.push(entry.model.group)
    }
    targets.push(...this.wiresRoot.children)
    return targets
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      this.partsRoot.remove(entry.model.group)
      disposeObject3D(entry.model.group)
    }
    this.entries.clear()
    this.clearWires()
  }

  dispose(): void {
    this.clear()
    this.root.removeFromParent()
    disposeObject3D(this.root)
  }

  private rebuildWires(): void {
    this.unresolvedWireIds = []
    this.clearWireMeshes()

    for (const wire of this.logicalWires) {
      const a =
        wire.a.partId !== undefined && wire.a.pinId
          ? this.getPinWorldPosition(wire.a.partId, wire.a.pinId)
          : null
      const b =
        wire.b.partId !== undefined && wire.b.pinId
          ? this.getPinWorldPosition(wire.b.partId, wire.b.pinId)
          : null

      if (!a || !b) {
        this.unresolvedWireIds.push(wire.id)
        continue
      }

      const mesh = this.buildWireMesh(a, b, wire.color ?? this.defaultWireColor, {
        wireId: wire.id,
        style: wire.style,
        archHeight: wire.archHeight,
      })
      mesh.userData.pduavWireId = wire.id
      this.wireMeshes.set(wire.id, mesh)
    }
  }

  private clearWireMeshes(): void {
    for (const mesh of this.wireMeshes.values()) {
      this.removeWireMesh(mesh)
    }
    this.wireMeshes.clear()
  }

  private removeWireMesh(mesh: THREE.Mesh): void {
    mesh.removeFromParent()
    disposeObject3D(mesh)
  }
}
