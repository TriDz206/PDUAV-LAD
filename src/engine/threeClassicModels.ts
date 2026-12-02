import * as THREE from 'three'
import type { HardwareComponent, PinDef } from '../types/lab'
import type {
  ComponentModelBuild,
  ModelFootprint,
  ModelPinAnchor,
} from './threeModelTypes'

const COMMON_MODEL_NOTE =
  'Model tham chiếu kỹ thuật dựng procedural; chưa phải CAD đã xác minh. Vị trí chân là ước lượng để bố trí/nối dây 3D, không dùng kiểm tra cơ khí.'

const ANCHOR_NOTE =
  'Ước lượng trên model tham chiếu từ vị trí rx/ry trong hardwareCatalog; chưa đo CAD.'

/** Metadata của 10 linh kiện cổ điển (không có model CAD thật). */
export const CLASSIC_MODEL_METADATA: Record<
  string,
  { footprint: ModelFootprint; notes: string[] }
> = {
  breadboard: {
    footprint: { width: 6.2, depth: 3.2, height: 0.3, groundOffset: 0 },
    notes: ['Breadboard MB-102: lưới lỗ mô phỏng; catalog không khai báo PinDef nên không có pin anchor.'],
  },
  resistor: {
    footprint: { width: 1.8, depth: 0.35, height: 0.35, groundOffset: 0.04 },
    notes: ['Điện trở 1/4W: thân trụ nằm ngang + 2 chân dọc trục.'],
  },
  led: {
    footprint: { width: 0.5, depth: 0.4, height: 0.65, groundOffset: 0 },
    notes: ['LED 5mm: thân trụ đứng + vòm khuếch tán, 2 chân phân cực A/K.'],
  },
  capacitor: {
    footprint: { width: 0.55, depth: 0.4, height: 0.55, groundOffset: 0.05 },
    notes: ['Tụ điện phân cực: thân trụ đứng, 2 chân + / -.'],
  },
  diode: {
    footprint: { width: 1.3, depth: 0.3, height: 0.3, groundOffset: 0.05 },
    notes: ['Diode 1N4007/SS34: thân trụ nằm ngang, vạch cathode ở phía chân K.'],
  },
  button: {
    footprint: { width: 0.7, depth: 0.7, height: 0.35, groundOffset: 0 },
    notes: ['Nút nhấn tactile 6×6mm: 2 chân theo catalog (p1/p2).'],
  },
  pot: {
    footprint: { width: 0.8, depth: 0.8, height: 0.55, groundOffset: 0 },
    notes: ['Biến trở 10kΩ: 3 chân VCC/SIG/GND theo catalog.'],
  },
  arduino: {
    footprint: { width: 3.6, depth: 2.6, height: 0.4, groundOffset: 0 },
    notes: ['Arduino Uno R3: board tham chiếu form factor, chỉ mô phỏng 4 chân có trong catalog.'],
  },
  battery: {
    footprint: { width: 1.5, depth: 0.9, height: 1.0, groundOffset: 0.1 },
    notes: ['Khối nguồn DC/AC: 2 cực +5V/L và GND/N theo catalog.'],
  },
  switch: {
    footprint: { width: 1.2, depth: 0.9, height: 0.8, groundOffset: 0 },
    notes: ['Tải đèn/công tắc: 2 cực IN(NO)/OUT(N) theo catalog.'],
  },
}

function standardMaterial(
  color: string,
  options: { roughness?: number; metalness?: number; emissive?: string; emissiveIntensity?: number } = {},
): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: options.roughness ?? 0.55,
    metalness: options.metalness ?? 0.05,
    emissive: options.emissive ?? '#000000',
    emissiveIntensity: options.emissiveIntensity ?? 0,
  })
}

function addBox(
  group: THREE.Group,
  width: number,
  height: number,
  depth: number,
  material: THREE.Material,
  x: number,
  y: number,
  z: number,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material)
  mesh.position.set(x, y, z)
  group.add(mesh)
  return mesh
}

function addCylinder(
  group: THREE.Group,
  radius: number,
  height: number,
  material: THREE.Material,
  x: number,
  y: number,
  z: number,
  rotationZ = 0,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, 20), material)
  mesh.position.set(x, y, z)
  mesh.rotation.z = rotationZ
  group.add(mesh)
  return mesh
}

/**
 * Tạo anchor cho toàn bộ chân có trong catalog.
 * Không tự thêm chân ngoài `PinDef`; nếu thiếu vị trí thì để `missingPinIds` báo lại.
 */
function buildCatalogAnchors(
  component: HardwareComponent | undefined,
  positions: (pin: PinDef, index: number) => [number, number, number],
  note = ANCHOR_NOTE,
): Record<string, ModelPinAnchor> {
  const anchors: Record<string, ModelPinAnchor> = {}
  for (const [index, pin] of (component?.pins ?? []).entries()) {
    const [x, y, z] = positions(pin, index)
    anchors[pin.id] = {
      pinId: pin.id,
      position: new THREE.Vector3(x, y, z),
      confidence: 'estimated',
      source: 'reference-model',
      note,
    }
  }
  return anchors
}

function finishClassic(
  catalogType: string,
  group: THREE.Group,
  footprint: ModelFootprint,
  anchors: Record<string, ModelPinAnchor>,
  extraNotes: string[],
  component: HardwareComponent | undefined,
): ComponentModelBuild {
  const missingPinIds = (component?.pins ?? [])
    .map((pin) => pin.id)
    .filter((pinId) => !anchors[pinId])

  return {
    catalogType,
    group,
    pinAnchors: anchors,
    missingPinIds,
    footprint: { ...footprint },
    isReferenceModel: true,
    notes: [COMMON_MODEL_NOTE, ...extraNotes],
  }
}

/**
 * Dựng model 3D tham chiếu cho một linh kiện cổ điển.
 * Trả về `null` nếu type không nằm trong danh sách hỗ trợ.
 */
export function buildClassicComponentModel(
  catalogType: string,
  component: HardwareComponent | undefined,
): ComponentModelBuild | null {
  const meta = CLASSIC_MODEL_METADATA[catalogType]
  if (!meta) return null

  const group = new THREE.Group()
  const { footprint } = meta

  switch (catalogType) {
    case 'breadboard': {
      addBox(group, footprint.width, footprint.height, footprint.depth, standardMaterial('#e2e8f0', { roughness: 0.8 }), 0, footprint.height / 2, 0)
      addBox(group, footprint.width - 0.2, 0.02, 0.14, standardMaterial('#94a3b8'), 0, footprint.height + 0.01, 0)

      const holeGeometry = new THREE.CylinderGeometry(0.035, 0.035, 0.06, 8)
      const holeMaterial = standardMaterial('#0f172a', { roughness: 0.9 })
      const holes = new THREE.InstancedMesh(holeGeometry, holeMaterial, 300)
      const dummy = new THREE.Object3D()
      let index = 0
      for (let row = 0; row < 10; row += 1) {
        for (let col = 0; col < 30; col += 1) {
          dummy.position.set(-2.7 + col * 0.186, footprint.height + 0.01, -1.0 + row * 0.22)
          dummy.updateMatrix()
          holes.setMatrixAt(index, dummy.matrix)
          index += 1
        }
      }
      holes.instanceMatrix.needsUpdate = true
      group.add(holes)

      return finishClassic(catalogType, group, footprint, {}, meta.notes, component)
    }

    case 'resistor': {
      const leadMaterial = standardMaterial('#cbd5e1', { metalness: 0.8, roughness: 0.25 })
      addCylinder(group, 0.14, 1.2, standardMaterial('#d6b98c', { roughness: 0.5 }), 0, 0.18, 0, Math.PI / 2)
      addCylinder(group, 0.018, 0.36, leadMaterial, -0.72, 0.18, 0, Math.PI / 2)
      addCylinder(group, 0.018, 0.36, leadMaterial, 0.72, 0.18, 0, Math.PI / 2)
      for (const [bandX, bandColor] of [
        [-0.32, '#78350f'],
        [-0.14, '#b91c1c'],
        [0.18, '#a16207'],
      ] as const) {
        addCylinder(group, 0.145, 0.05, standardMaterial(bandColor), bandX, 0.18, 0, Math.PI / 2)
      }

      const anchors = buildCatalogAnchors(component, (pin) => [
        pin.id === 'p1' ? -0.9 : 0.9,
        0.18,
        0,
      ])
      return finishClassic(catalogType, group, footprint, anchors, meta.notes, component)
    }

    case 'led': {
      const ledMaterial = standardMaterial('#dc2626', {
        roughness: 0.28,
        emissive: '#7f1d1d',
        emissiveIntensity: 0.2,
      })
      addCylinder(group, 0.2, 0.34, ledMaterial, 0, 0.3, 0)
      const dome = new THREE.Mesh(new THREE.SphereGeometry(0.2, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), ledMaterial)
      dome.position.set(0, 0.47, 0)
      group.add(dome)

      const leadMaterial = standardMaterial('#cbd5e1', { metalness: 0.8, roughness: 0.25 })
      addCylinder(group, 0.016, 0.22, leadMaterial, -0.14, 0.11, 0)
      addCylinder(group, 0.016, 0.22, leadMaterial, 0.14, 0.11, 0)

      const anchors = buildCatalogAnchors(component, (pin) => [
        pin.id === 'anode' ? -0.14 : 0.14,
        0.04,
        0.08,
      ])
      return finishClassic(catalogType, group, footprint, anchors, meta.notes, component)
    }

    case 'capacitor': {
      addCylinder(group, 0.24, 0.5, standardMaterial('#1e3a8a', { roughness: 0.45 }), 0, 0.3, 0)
      addCylinder(group, 0.245, 0.05, standardMaterial('#cbd5e1', { metalness: 0.7 }), 0, 0.52, 0)
      addBox(group, 0.06, 0.5, 0.02, standardMaterial('#e2e8f0'), 0.22, 0.3, 0.24)

      const leadMaterial = standardMaterial('#cbd5e1', { metalness: 0.8, roughness: 0.25 })
      addCylinder(group, 0.018, 0.22, leadMaterial, -0.14, 0.11, 0)
      addCylinder(group, 0.018, 0.22, leadMaterial, 0.14, 0.11, 0)

      const anchors = buildCatalogAnchors(component, (pin) => [
        pin.id === 'pos' ? -0.14 : 0.14,
        0.04,
        0.08,
      ])
      return finishClassic(catalogType, group, footprint, anchors, meta.notes, component)
    }

    case 'diode': {
      const bodyMaterial = standardMaterial('#1f2937', { roughness: 0.4 })
      addCylinder(group, 0.12, 0.8, bodyMaterial, 0, 0.16, 0, Math.PI / 2)
      addCylinder(group, 0.125, 0.06, standardMaterial('#e2e8f0'), 0.22, 0.16, 0, Math.PI / 2)

      const leadMaterial = standardMaterial('#cbd5e1', { metalness: 0.8, roughness: 0.25 })
      addCylinder(group, 0.016, 0.32, leadMaterial, -0.56, 0.16, 0, Math.PI / 2)
      addCylinder(group, 0.016, 0.32, leadMaterial, 0.56, 0.16, 0, Math.PI / 2)

      const anchors = buildCatalogAnchors(component, (pin) => [
        pin.id === 'a' ? -0.72 : 0.72,
        0.16,
        0,
      ])
      return finishClassic(catalogType, group, footprint, anchors, meta.notes, component)
    }

    case 'button': {
      addBox(group, 0.6, 0.18, 0.6, standardMaterial('#111827', { roughness: 0.6 }), 0, 0.09, 0)
      addCylinder(group, 0.17, 0.12, standardMaterial('#ef4444', { roughness: 0.4 }), 0, 0.24, 0)
      const leadMaterial = standardMaterial('#cbd5e1', { metalness: 0.8, roughness: 0.25 })
      addCylinder(group, 0.016, 0.16, leadMaterial, -0.25, 0.08, 0.28)
      addCylinder(group, 0.016, 0.16, leadMaterial, 0.25, 0.08, 0.28)

      const anchors = buildCatalogAnchors(component, (pin) => [
        pin.id === 'p1' ? -0.25 : 0.25,
        0.05,
        0.4,
      ])
      return finishClassic(catalogType, group, footprint, anchors, meta.notes, component)
    }

    case 'pot': {
      addBox(group, 0.72, 0.3, 0.72, standardMaterial('#1e293b', { roughness: 0.55 }), 0, 0.15, 0)
      addCylinder(group, 0.14, 0.28, standardMaterial('#cbd5e1', { metalness: 0.65, roughness: 0.3 }), 0, 0.42, 0)
      addBox(group, 0.34, 0.05, 0.08, standardMaterial('#0f172a'), 0, 0.57, 0)

      const anchorX: Record<string, number> = { vcc: -0.24, wip: 0, gnd: 0.24 }
      const anchors = buildCatalogAnchors(component, (pin) => [
        anchorX[pin.id] ?? 0,
        0.06,
        0.42,
      ])
      return finishClassic(catalogType, group, footprint, anchors, meta.notes, component)
    }

    case 'arduino': {
      addBox(group, 3.6, 0.14, 2.6, standardMaterial('#166534', { roughness: 0.6 }), 0, 0.07, 0)
      addBox(group, 3.1, 0.2, 0.16, standardMaterial('#0f172a'), 0, 0.2, 1.1)
      addBox(group, 3.1, 0.2, 0.16, standardMaterial('#0f172a'), 0, 0.2, -1.1)
      addBox(group, 0.5, 0.22, 0.36, standardMaterial('#cbd5e1', { metalness: 0.5 }), -1.3, 0.2, -0.9)

      const anchors = buildCatalogAnchors(component, (pin) => [
        (pin.rx - 0.5) * 3.6,
        0.3,
        pin.ry < 0.5 ? -1.12 : 1.12,
      ])
      return finishClassic(catalogType, group, footprint, anchors, meta.notes, component)
    }

    case 'battery': {
      addBox(group, 1.3, 0.7, 0.8, standardMaterial('#1f2937', { roughness: 0.5 }), 0, 0.45, 0)
      addCylinder(group, 0.08, 0.16, standardMaterial('#eab308', { metalness: 0.7 }), -0.35, 0.88, 0)
      addCylinder(group, 0.08, 0.16, standardMaterial('#cbd5e1', { metalness: 0.7 }), 0.35, 0.88, 0)
      addBox(group, 0.7, 0.18, 0.05, standardMaterial('#e2e8f0'), 0, 0.5, 0.42)

      const anchors = buildCatalogAnchors(component, (pin) => [
        pin.id === 'pos' ? -0.35 : 0.35,
        0.98,
        0,
      ])
      return finishClassic(catalogType, group, footprint, anchors, meta.notes, component)
    }

    case 'switch': {
      addBox(group, 1.1, 0.2, 0.8, standardMaterial('#334155', { roughness: 0.6 }), 0, 0.1, 0)
      const bulbMaterial = standardMaterial('#fde68a', {
        roughness: 0.2,
        emissive: '#facc15',
        emissiveIntensity: 0.35,
      })
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.28, 20, 14), bulbMaterial)
      bulb.position.set(0, 0.45, 0)
      group.add(bulb)
      addCylinder(group, 0.1, 0.14, standardMaterial('#94a3b8', { metalness: 0.6 }), 0, 0.24, 0)

      const anchors = buildCatalogAnchors(component, (pin) => [
        pin.id === 'in' ? -0.4 : 0.4,
        0.12,
        0.44,
      ])
      return finishClassic(catalogType, group, footprint, anchors, meta.notes, component)
    }

    default:
      return null
  }
}
