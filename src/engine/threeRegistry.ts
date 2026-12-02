import * as THREE from 'three'
import { DEFAULT_HARDWARE_CATALOG, findComponentByType } from '../data/hardwareCatalog'
import type { HardwareComponent } from '../types/lab'
import type {
  ComponentModelBuild,
  ComponentModelInfo,
  ModelFootprint,
  ModelPinAnchor,
  PinAnchorConfidence,
  PinAnchorSource,
} from './threeModelTypes'
import {
  buildBh1750,
  buildKeypad4x4,
  buildLcd2004,
  buildMkeB03Shield,
  buildMkeM01Led,
  buildMkeM05Relay,
  buildMkeM09Rtc,
  buildMkeS02,
  buildVietduinoEsp32,
  type DynamicRefs,
} from './threeModels'
import {
  buildClassicComponentModel,
  CLASSIC_MODEL_METADATA,
} from './threeClassicModels'

const PLACEHOLDER_NOTE =
  'Linh kiện chưa có model 3D chuyên biệt. Đang hiển thị placeholder tham chiếu để vẫn có thể bố trí và nối dây; không phải CAD đã xác minh.'

type Vec3 = [number, number, number]

const REAL_REFERENCE_NOTE =
  'Model 3D dựng procedural trong threeModels, là mô hình tham chiếu (REFERENCE-BASED), chưa phải CAD đã xác minh.'

const HEADER_ANCHOR_NOTE =
  'Ước lượng: x suy ra từ rx trong hardwareCatalog, z gán theo hàng header gần/xa; chưa đo CAD.'

const MODULE_ANCHOR_NOTE =
  'Ước lượng theo hình học connector của model tham chiếu trong threeModels; chưa đo CAD.'

/**
 * Alias type cũ -> type chuẩn của hardwareCatalog.
 * `lcd2004` là tên ComponentTarget trong ThreeDView cũ, còn catalog dùng `lcd2004_i2c`.
 */
export const MODEL_TYPE_ALIASES: Record<string, string> = {
  lcd2004: 'lcd2004_i2c',
}

export function resolveCatalogType(type: string): string {
  return MODEL_TYPE_ALIASES[type] ?? type
}

function createAnchor(
  pinId: string,
  position: Vec3,
  confidence: PinAnchorConfidence,
  source: PinAnchorSource,
  note: string,
): ModelPinAnchor {
  return {
    pinId,
    position: new THREE.Vector3(position[0], position[1], position[2]),
    confidence,
    source,
    note,
  }
}

/**
 * Sinh anchor cho các board có header hai hàng (ESP32, MKE-B03).
 * Tọa độ x lấy theo rx của catalog, z gán theo hàng header thực tế của model.
 * Đây là ước lượng có ghi chú, không phải đo CAD.
 */
function buildHeaderAnchors(
  catalogType: string,
  config: { width: number; y: number; backZ: number; frontZ: number },
): Record<string, ModelPinAnchor> {
  const component = findComponentByType(DEFAULT_HARDWARE_CATALOG, catalogType)
  const anchors: Record<string, ModelPinAnchor> = {}
  for (const pin of component?.pins ?? []) {
    const x = Math.round((pin.rx - 0.5) * config.width * 1000) / 1000
    const z = pin.ry < 0.5 ? config.backZ : config.frontZ
    anchors[pin.id] = createAnchor(
      pin.id,
      [x, config.y, z],
      'estimated',
      'catalog-rx-ry',
      HEADER_ANCHOR_NOTE,
    )
  }
  return anchors
}

function buildModuleAnchors(
  catalogType: string,
  positions: Record<string, Vec3>,
): Record<string, ModelPinAnchor> {
  const component = findComponentByType(DEFAULT_HARDWARE_CATALOG, catalogType)
  const anchors: Record<string, ModelPinAnchor> = {}
  for (const pin of component?.pins ?? []) {
    const position = positions[pin.id]
    if (!position) continue
    anchors[pin.id] = createAnchor(
      pin.id,
      position,
      'estimated',
      'model-geometry',
      MODULE_ANCHOR_NOTE,
    )
  }
  return anchors
}

interface RealModelDefinition {
  footprint: ModelFootprint
  notes: string[]
  build: () => THREE.Group
  createAnchors: () => Record<string, ModelPinAnchor>
}

const KEYPAD_PIN_ORDER = ['r1', 'r2', 'r3', 'r4', 'c1', 'c2', 'c3', 'c4'] as const

/**
 * Registry model cho 9 linh kiện thật.
 * Mỗi entry dựng đúng một linh kiện đơn lẻ, không phụ thuộc layout cụm cố định.
 */
const REAL_MODEL_DEFINITIONS: Record<string, RealModelDefinition> = {
  vietduino_esp32: {
    footprint: { width: 4.2, depth: 3.2, height: 1.1, groundOffset: 0.07 },
    notes: [REAL_REFERENCE_NOTE, 'Header hai hàng theo form factor Arduino Uno.'],
    build: () => buildVietduinoEsp32(),
    createAnchors: () =>
      buildHeaderAnchors('vietduino_esp32', {
        width: 4.2,
        y: 0.52,
        backZ: -1.42,
        frontZ: 1.42,
      }),
  },
  mke_b03: {
    footprint: { width: 4.2, depth: 3.2, height: 1.1, groundOffset: 0.07 },
    notes: [REAL_REFERENCE_NOTE, 'Board shield cắm chồng lên Vietduino ESP32.'],
    build: () => buildMkeB03Shield(),
    createAnchors: () =>
      buildHeaderAnchors('mke_b03', {
        width: 4.2,
        y: 0.32,
        backZ: -1.42,
        frontZ: 1.42,
      }),
  },
  bh1750: {
    footprint: { width: 1.05, depth: 1.25, height: 0.3, groundOffset: 0.05 },
    notes: [REAL_REFERENCE_NOTE, 'Hàng 5 chân VCC/GND/SCL/SDA/ADDR ở cạnh connector.'],
    build: () => buildBh1750(),
    createAnchors: () =>
      buildModuleAnchors('bh1750', {
        vcc: [-0.34, 0.25, 0.5],
        gnd: [-0.17, 0.25, 0.5],
        scl: [0, 0.25, 0.5],
        sda: [0.17, 0.25, 0.5],
        addr: [0.34, 0.25, 0.5],
      }),
  },
  mke_s02: {
    footprint: { width: 1.1, depth: 1.45, height: 0.5, groundOffset: 0.06 },
    notes: [REAL_REFERENCE_NOTE, 'Giắc XH2.54 3 pin S / + / - ở cạnh trước.'],
    build: () => buildMkeS02(),
    createAnchors: () =>
      buildModuleAnchors('mke_s02', {
        sig: [-0.18, 0.33, 0.62],
        vcc: [0, 0.33, 0.62],
        gnd: [0.18, 0.33, 0.62],
      }),
  },
  mke_m09: {
    footprint: { width: 1.45, depth: 1.3, height: 0.6, groundOffset: 0.2 },
    notes: [
      REAL_REFERENCE_NOTE,
      'Giữ đúng RTC DS1307, pin CR2032 mặt sau; không đổi sang DS3231.',
    ],
    build: () => buildMkeM09Rtc(),
    createAnchors: () =>
      buildModuleAnchors('mke_m09', {
        gnd: [-0.24, 0.31, 0.62],
        '5v': [-0.08, 0.31, 0.62],
        sda: [0.08, 0.31, 0.62],
        scl: [0.24, 0.31, 0.62],
      }),
  },
  lcd2004_i2c: {
    footprint: { width: 4.4, depth: 2.55, height: 1.1, groundOffset: 0.42 },
    notes: [
      REAL_REFERENCE_NOTE,
      'Cụm LCD 2004A + PCF8574T; anchor I2C đặt gần cụm backpack mặt sau để dễ nối dây.',
    ],
    build: () => {
      const refs: DynamicRefs = { peripherals: [] }
      return buildLcd2004(refs)
    },
    createAnchors: () =>
      buildModuleAnchors('lcd2004_i2c', {
        gnd: [-1.5, 0.12, -0.95],
        vcc: [-1.1, 0.12, -0.95],
        sda: [-0.7, 0.12, -0.95],
        scl: [-0.3, 0.12, -0.95],
      }),
  },
  keypad4x4: {
    footprint: { width: 2.75, depth: 2.95, height: 0.55, groundOffset: 0.07 },
    notes: [
      REAL_REFERENCE_NOTE,
      'Thứ tự chân R1..R4, C1..C4 theo catalog; tọa độ x là ước lượng trải đều theo cạnh.',
    ],
    build: () => buildKeypad4x4(),
    createAnchors: () => {
      const positions: Record<string, Vec3> = {}
      for (const [index, pinId] of KEYPAD_PIN_ORDER.entries()) {
        positions[pinId] = [-1.05 + index * 0.3, 0.18, 1.5]
      }
      return buildModuleAnchors('keypad4x4', positions)
    },
  },
  mke_m01: {
    footprint: { width: 1.15, depth: 1.65, height: 0.7, groundOffset: 0.06 },
    notes: [REAL_REFERENCE_NOTE, 'Module LED 10mm; giữ đúng chân S / + / -.'],
    build: () => {
      const refs: DynamicRefs = { peripherals: [] }
      return buildMkeM01Led(refs, 1)
    },
    createAnchors: () =>
      buildModuleAnchors('mke_m01', {
        sig: [-0.18, 0.33, 0.74],
        vcc: [0, 0.33, 0.74],
        gnd: [0.18, 0.33, 0.74],
      }),
  },
  mke_m05: {
    footprint: { width: 1.3, depth: 2.35, height: 1.0, groundOffset: 0.06 },
    notes: [
      REAL_REFERENCE_NOTE,
      'Module Relay MKE-M05: giữ đúng chân điều khiển S/+/- và tiếp điểm NC/COM/NO.',
    ],
    build: () => {
      const refs: DynamicRefs = { peripherals: [] }
      return buildMkeM05Relay(refs, 1)
    },
    createAnchors: () =>
      buildModuleAnchors('mke_m05', {
        sig: [-0.18, 0.33, 1.1],
        vcc: [0, 0.33, 1.1],
        gnd: [0.18, 0.33, 1.1],
        nc: [-0.3, 0.62, -0.9],
        com: [0, 0.62, -0.9],
        no: [0.3, 0.62, -0.9],
      }),
  },
}

function createBuildResult(
  catalogType: string,
  group: THREE.Group,
  footprint: ModelFootprint,
  pinAnchors: Record<string, ModelPinAnchor>,
  notes: string[],
  component: HardwareComponent | undefined,
): ComponentModelBuild {
  const missingPinIds = (component?.pins ?? [])
    .map((pin) => pin.id)
    .filter((pinId) => !pinAnchors[pinId])

  return {
    catalogType,
    group,
    pinAnchors,
    missingPinIds,
    footprint: { ...footprint },
    isReferenceModel: true,
    notes: [...notes],
  }
}

function estimatePlaceholderFootprint(component?: HardwareComponent): ModelFootprint {
  const width = Math.max(0.7, (component?.width ?? 120) / 80)
  const depth = Math.max(0.55, (component?.height ?? 90) / 100)
  const height = Math.max(0.22, 0.18 + Math.min(0.8, depth * 0.25))
  return { width, depth, height, groundOffset: 0.03 }
}

function buildPlaceholderModel(component: HardwareComponent): ComponentModelBuild {
  const footprint = estimatePlaceholderFootprint(component)
  const group = new THREE.Group()
  group.name = `placeholder:${component.type}`

  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.72,
    metalness: 0.08,
  })
  const edgeMat = new THREE.MeshStandardMaterial({
    color: 0x60a5fa,
    emissive: 0x1d4ed8,
    emissiveIntensity: 0.18,
    roughness: 0.5,
    metalness: 0.2,
  })
  const base = new THREE.Mesh(
    new THREE.BoxGeometry(footprint.width, footprint.height, footprint.depth),
    bodyMat,
  )
  base.position.y = footprint.height / 2
  base.castShadow = true
  base.receiveShadow = true
  group.add(base)

  const rim = new THREE.Mesh(
    new THREE.BoxGeometry(footprint.width * 0.96, 0.03, footprint.depth * 0.96),
    edgeMat,
  )
  rim.position.y = footprint.height + 0.015
  group.add(rim)

  const pinAnchors: Record<string, ModelPinAnchor> = {}
  const missingPinIds: string[] = []
  for (const pin of component.pins ?? []) {
    const x = (pin.rx - 0.5) * footprint.width * 0.9
    const y = footprint.height + 0.04
    const z = pin.ry < 0.5 ? -footprint.depth / 2 + 0.08 : footprint.depth / 2 - 0.08
    pinAnchors[pin.id] = {
      pinId: pin.id,
      position: new THREE.Vector3(x, y, z),
      confidence: 'estimated',
      source: 'catalog-rx-ry',
      note: 'Anchor ước lượng từ rx/ry catalog trên placeholder; chưa phải CAD/footprint đã xác minh.',
    }
  }
  for (const pin of component.pins ?? []) {
    if (!pinAnchors[pin.id]) missingPinIds.push(pin.id)
  }

  return {
    catalogType: resolveCatalogType(component.type),
    group,
    pinAnchors,
    missingPinIds,
    footprint,
    isReferenceModel: true,
    isPlaceholder: true,
    notes: [
      PLACEHOLDER_NOTE,
      'Vị trí chân là ước lượng từ tọa độ rx/ry catalog để hỗ trợ bố trí/nối dây.',
    ],
  }
}

/**
 * Dựng model 3D cho một type của hardwareCatalog.
 * Hỗ trợ alias cũ `lcd2004` -> `lcd2004_i2c`.
 *
 * Luôn trả về model (placeholder nếu chưa có model chuyên biệt) khi có component trong catalog.
 */
export function buildComponentModel(
  catalogType: string,
  componentOverride?: HardwareComponent,
): ComponentModelBuild | null {
  const resolvedType = resolveCatalogType(catalogType)
  const component =
    componentOverride ?? findComponentByType(DEFAULT_HARDWARE_CATALOG, resolvedType)
  if (!component) return null

  const real = REAL_MODEL_DEFINITIONS[resolvedType]
  if (real) {
    return createBuildResult(
      resolvedType,
      real.build(),
      real.footprint,
      real.createAnchors(),
      real.notes,
      component,
    )
  }

  if (CLASSIC_MODEL_METADATA[resolvedType]) {
    return buildClassicComponentModel(resolvedType, component)
  }

  return buildPlaceholderModel(component)
}

/** Metadata nhẹ để kiểm tra model tồn tại mà không cần dựng mesh. */
export function getComponentModelInfo(catalogType: string): ComponentModelInfo | null {
  const resolvedType = resolveCatalogType(catalogType)
  const component = findComponentByType(DEFAULT_HARDWARE_CATALOG, resolvedType)
  const real = REAL_MODEL_DEFINITIONS[resolvedType]
  if (real) {
    return {
      catalogType: resolvedType,
      isReferenceModel: true,
      isPlaceholder: false,
      footprint: { ...real.footprint },
      notes: [...real.notes],
    }
  }

  const classic = CLASSIC_MODEL_METADATA[resolvedType]
  if (classic) {
    return {
      catalogType: resolvedType,
      isReferenceModel: true,
      isPlaceholder: false,
      footprint: { ...classic.footprint },
      notes: [...classic.notes],
    }
  }

  if (component) {
    return {
      catalogType: resolvedType,
      isReferenceModel: true,
      isPlaceholder: true,
      footprint: estimatePlaceholderFootprint(component),
      notes: [PLACEHOLDER_NOTE],
    }
  }

  return null
}

export function hasComponentModel(catalogType: string): boolean {
  return getComponentModelInfo(catalogType) !== null
}

export function isPlaceholderModel(catalogType: string): boolean {
  return getComponentModelInfo(catalogType)?.isPlaceholder === true
}

/** Danh sách type chuẩn có model 3D (không gồm alias). */
export function listSupportedCatalogTypes(): string[] {
  return [
    ...Object.keys(REAL_MODEL_DEFINITIONS),
    ...Object.keys(CLASSIC_MODEL_METADATA),
  ].sort()
}
