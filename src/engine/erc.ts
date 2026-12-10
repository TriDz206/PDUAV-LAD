import { findComponentByType } from '../data/hardwareCatalog'
import {
  breadboardHoleNodeForHole,
  getBreadboardHoles,
  resolveBreadboardHole,
  type BreadboardHole,
} from './breadboard'
import type {
  ErcIssue,
  ErcRuleId,
  ErcSeverity,
  HardwareComponent,
  HardwareProfile,
  PinDef,
  PinRole,
  PlacedPart,
  Wire,
  WireEndpoint,
} from '../types/lab'

/* ==========================================================================
   ERC Phase 4 · Independent rule engine
   --------------------------------------------------------------------------
   Engine này chỉ kết luận từ topology (parts/wires/catalog pins). Không mô
   phỏng dòng/áp, không suy đoán thông số ngoài dữ liệu catalog. Khi thiếu dữ
   liệu, kết quả là INFO "chưa thể xác minh" thay vì báo lỗi giả.
   ========================================================================== */

export function getPartSize(catalog: HardwareComponent[], part: PlacedPart) {
  const def = findComponentByType(catalog, part.type)
  if (def) return { width: def.width, height: def.height }
  if (part.type === 'breadboard') return { width: 320, height: 205 }
  return { width: 108, height: 88 }
}

export function getPinAbsolutePosition(
  catalog: HardwareComponent[],
  part: PlacedPart,
  pinDef: PinDef,
): { x: number; y: number } {
  const { width, height } = getPartSize(catalog, part)
  const cx = width / 2
  const cy = height / 2
  const lx = pinDef.rx * width - cx
  const ly = pinDef.ry * height - cy
  const rad = (((part.rotation || 0) % 360) * Math.PI) / 180
  const cos = Math.round(Math.cos(rad))
  const sin = Math.round(Math.sin(rad))
  return {
    x: Math.round(part.x + cx + lx * cos - ly * sin),
    y: Math.round(part.y + cy + lx * sin + ly * cos),
  }
}

/* -------------------------------------------------------------------------- */
/* Rule metadata                                                              */
/* -------------------------------------------------------------------------- */

const RULE_IDS = {
  wire: 'ERC-001',
  duplicate: 'ERC-002',
  unconnected: 'ERC-003',
  power: 'ERC-004',
  ground: 'ERC-005',
  gpio: 'ERC-006',
  i2c: 'ERC-007',
  led: 'ERC-008',
  voltage: 'ERC-009',
  output: 'ERC-010',
  breadboard: 'ERC-011',
} as const satisfies Record<string, ErcRuleId>

const SEVERITY_RANK: Record<ErcSeverity, number> = {
  error: 0,
  warning: 1,
  info: 2,
}

const SUPPLY_ROLES: ReadonlySet<PinRole> = new Set<PinRole>(['VCC_5V', 'VCC_3V3'])
const CONTROLLER_TYPES: ReadonlySet<string> = new Set([
  'vietduino_esp32',
  'mke_b03',
  'arduino',
])
const ESP32_TYPES: ReadonlySet<string> = new Set(['vietduino_esp32', 'mke_b03'])
const PASSIVE_TYPES: ReadonlySet<string> = new Set([
  'resistor',
  'capacitor',
  'diode',
  'pot',
  'breadboard',
])
const AC_SAFE_TYPES: ReadonlySet<string> = new Set(['battery', 'switch', 'mke_m05'])
const OUTPUT_LOAD_TYPES: ReadonlySet<string> = new Set([
  'led',
  'mke_m01',
  'mke_m05',
  'keypad4x4',
])

/** GPIO strapping của ESP32 (tài liệu ESP32, không suy đoán từ catalog). */
const ESP32_STRAPPING_GPIOS: ReadonlySet<number> = new Set([0, 2, 5, 12, 15])

/**
 * Yêu cầu nguồn chỉ lấy từ mô tả catalog hiện có.
 * `accepts` là các mức nguồn catalog ghi rõ thiết bị chấp nhận.
 */
const SUPPLY_REQUIREMENTS: Record<
  string,
  { accepts: Array<'5V' | '3.3V'>; note: string }
> = {
  mke_m09: { accepts: ['5V'], note: 'MKE-M09 (DS1307) ghi 5VDC trong catalog.' },
  lcd2004_i2c: { accepts: ['5V'], note: 'LCD2004 I2C ghi 5VDC trong catalog.' },
  mke_s02: { accepts: ['5V'], note: 'MKE-S02 ghi nguồn 5VDC trong catalog.' },
  mke_m01: { accepts: ['5V'], note: 'MKE-M01 ghi nguồn 5VDC trong catalog.' },
  mke_m05: { accepts: ['5V'], note: 'Cuộn hút MKE-M05 ghi 5VDC trong catalog.' },
  bh1750: { accepts: ['3.3V', '5V'], note: 'BH1750 hỗ trợ 3.0–5V theo catalog.' },
  dht22: { accepts: ['3.3V', '5V'], note: 'DHT22 hỗ trợ 3.3V–5V theo catalog.' },
}

/* -------------------------------------------------------------------------- */
/* Internal topology types                                                    */
/* -------------------------------------------------------------------------- */

interface ResolvedPin {
  part: PlacedPart
  def: HardwareComponent
  pin: PinDef
  /** Node dùng cho union-find; ổn định theo partId + pinId. */
  node: string
  key: string
  x: number
  y: number
}

type EndpointProblem =
  | 'part-missing'
  | 'part-unknown'
  | 'pin-missing'
  | 'pin-ref-missing'
  | 'breadboard-hole-missing'

interface ResolvedEndpoint {
  node: string
  x: number
  y: number
  pin?: ResolvedPin
  partId?: number
  partName?: string
  label?: string
  problem?: EndpointProblem
  breadboardGroup?: string
  breadboardHoleId?: string
}

interface NetInfo {
  root: string
  pins: ResolvedPin[]
  wires: Wire[]
}

/* -------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* -------------------------------------------------------------------------- */

function isEsp32ControllerPin(pin: ResolvedPin): boolean {
  return ESP32_TYPES.has(pin.part.type) && pin.pin.gpio !== undefined
}

function netHasRole(net: NetInfo, role: PinRole): boolean {
  return net.pins.some((pin) => pin.pin.role === role)
}

function netVoltages(net: NetInfo): Set<'5V' | '3.3V'> {
  const voltages = new Set<'5V' | '3.3V'>()
  for (const pin of net.pins) {
    if (pin.pin.role === 'VCC_5V') voltages.add('5V')
    if (pin.pin.role === 'VCC_3V3') voltages.add('3.3V')
  }
  return voltages
}

function endpointCoordNode(x: number, y: number): string {
  return `pt:${Math.round(x)}:${Math.round(y)}`
}

function describePin(pin: ResolvedPin): string {
  return `${pin.part.name}.${pin.pin.label}`
}

/* -------------------------------------------------------------------------- */
/* Public engine                                                              */
/* -------------------------------------------------------------------------- */

export function runCircuitErc(
  catalog: HardwareComponent[],
  parts: PlacedPart[],
  wires: Wire[],
): ErcIssue[] {
  const issues: ErcIssue[] = []
  const seen = new Set<string>()

  const add = (
    finding: Omit<ErcIssue, 'code' | 'resolved'> & { resolved?: boolean },
  ) => {
    if (seen.has(finding.id)) return
    seen.add(finding.id)
    issues.push({
      ...finding,
      code: finding.ruleId,
      resolved: finding.resolved ?? false,
    })
  }

  /* Empty circuit: one clear INFO, no fabricated errors. */
  if (parts.length === 0) {
    add({
      id: 'ERC-010:empty',
      ruleId: RULE_IDS.output,
      severity: 'info',
      title: 'Sơ đồ đang trống',
      detail: 'Chưa có linh kiện nào để kiểm tra ERC.',
      cause: 'Không có phần tử nào trong state parts của sơ đồ hiện tại.',
      suggestedChecks: [
        'Thêm linh kiện từ thư viện bên trái.',
        'Hoặc nạp sơ đồ mẫu Hoa Cúc để kiểm tra một mạch đầy đủ.',
      ],
      resolved: false,
      undetermined: true,
    })
    return issues
  }

  /* ------------------------------ Build pins ----------------------------- */

  const partById = new Map(parts.map((part) => [part.id, part]))
  const defByPart = new Map<number, HardwareComponent>()
  const pinsByPart = new Map<number, ResolvedPin[]>()
  const allPins: ResolvedPin[] = []
  const pinByKey = new Map<string, ResolvedPin>()

  for (const part of parts) {
    const def = findComponentByType(catalog, part.type)
    if (!def) continue
    defByPart.set(part.id, def)
    const resolved: ResolvedPin[] = []
    for (const pin of def.pins) {
      const pos = getPinAbsolutePosition(catalog, part, pin)
      const item: ResolvedPin = {
        part,
        def,
        pin,
        key: `${part.id}:${pin.id}`,
        node: `pin:${part.id}:${pin.id}`,
        x: pos.x,
        y: pos.y,
      }
      resolved.push(item)
      allPins.push(item)
      pinByKey.set(item.key, item)
    }
    pinsByPart.set(part.id, resolved)
  }

  /*
   * Legacy coordinate-only wires (trước khi có holeId) vẫn được đối chiếu với
   * lỗ breadboard gần nhất. Đây là dữ liệu chỉ đọc; không tự sửa project.
   */
  const allBreadboardHoles: Array<{ part: PlacedPart; hole: BreadboardHole }> = []
  for (const part of parts) {
    if (part.type !== 'breadboard') continue
    for (const hole of getBreadboardHoles(part)) {
      allBreadboardHoles.push({ part, hole })
    }
  }

  const resolveEndpoint = (endpoint: WireEndpoint): ResolvedEndpoint => {
    const coordNode = endpointCoordNode(endpoint.x, endpoint.y)

    if (endpoint.partId !== undefined) {
      const part = partById.get(endpoint.partId)
      if (!part) {
        return {
          node: coordNode,
          x: endpoint.x,
          y: endpoint.y,
          partId: endpoint.partId,
          label: endpoint.pinLabel,
          problem: 'part-missing',
        }
      }

      const def = defByPart.get(part.id)
      if (!def) {
        return {
          node: `unknown:${part.id}:${endpoint.pinId ?? endpoint.pinLabel ?? coordNode}`,
          x: endpoint.x,
          y: endpoint.y,
          partId: part.id,
          partName: part.name,
          label: endpoint.pinLabel,
          problem: 'part-unknown',
        }
      }

      /* Breadboard: lỗ có danh tính ổn định và nhóm điện thật. */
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
            node: breadboardHoleNodeForHole(part.id, hole),
            x: hole.x,
            y: hole.y,
            partId: part.id,
            partName: part.name,
            label: hole.label,
            breadboardGroup: hole.group,
            breadboardHoleId: hole.id,
          }
        }
        return {
          node: coordNode,
          x: endpoint.x,
          y: endpoint.y,
          partId: part.id,
          partName: part.name,
          label: endpoint.pinLabel,
          problem: 'breadboard-hole-missing',
        }
      }

      /* Parts without catalog pins: coordinate junction. */
      if (def.pins.length === 0) {
        return {
          node: coordNode,
          x: endpoint.x,
          y: endpoint.y,
          partId: part.id,
          partName: part.name,
          label: endpoint.pinLabel,
        }
      }

      let pin = endpoint.pinId ? pinByKey.get(`${part.id}:${endpoint.pinId}`) : undefined
      if (!pin && !endpoint.pinId && endpoint.pinLabel) {
        pin = pinsByPart
          .get(part.id)
          ?.find((candidate) => candidate.pin.label === endpoint.pinLabel)
      }

      if (!pin) {
        return {
          node: coordNode,
          x: endpoint.x,
          y: endpoint.y,
          partId: part.id,
          partName: part.name,
          label: endpoint.pinLabel,
          problem: endpoint.pinId ? 'pin-missing' : 'pin-ref-missing',
        }
      }

      return {
        node: pin.node,
        x: endpoint.x,
        y: endpoint.y,
        pin,
        partId: part.id,
        partName: part.name,
        label: pin.pin.label,
      }
    }

    /* Legacy coordinate-only wire: accept a pin if it is visually on it. */
    const nearest = allPins.find(
      (pin) => Math.hypot(pin.x - endpoint.x, pin.y - endpoint.y) <= 10,
    )
    if (nearest) {
      return {
        node: nearest.node,
        x: endpoint.x,
        y: endpoint.y,
        pin: nearest,
        partId: nearest.part.id,
        partName: nearest.part.name,
        label: nearest.pin.label,
      }
    }

    let nearestHole: { part: PlacedPart; hole: BreadboardHole } | undefined
    let nearestHoleDistance = Number.POSITIVE_INFINITY
    for (const item of allBreadboardHoles) {
      const distance = Math.hypot(item.hole.x - endpoint.x, item.hole.y - endpoint.y)
      if (distance <= 10 && distance < nearestHoleDistance) {
        nearestHole = item
        nearestHoleDistance = distance
      }
    }
    if (nearestHole) {
      return {
        node: breadboardHoleNodeForHole(nearestHole.part.id, nearestHole.hole),
        x: nearestHole.hole.x,
        y: nearestHole.hole.y,
        partId: nearestHole.part.id,
        partName: nearestHole.part.name,
        label: nearestHole.hole.label,
        breadboardGroup: nearestHole.hole.group,
        breadboardHoleId: nearestHole.hole.id,
      }
    }

    return {
      node: coordNode,
      x: endpoint.x,
      y: endpoint.y,
      label: endpoint.pinLabel,
    }
  }

  const resolvedWires = wires.map((wire) => ({
    wire,
    a: resolveEndpoint(wire.a),
    b: resolveEndpoint(wire.b),
  }))

  /* Node degree is used only to avoid warning about a genuinely dangling
     coordinate-only endpoint (breadboard junctions are intentionally shared). */
  const nodeDegree = new Map<string, number>()
  for (const item of resolvedWires) {
    nodeDegree.set(item.a.node, (nodeDegree.get(item.a.node) ?? 0) + 1)
    nodeDegree.set(item.b.node, (nodeDegree.get(item.b.node) ?? 0) + 1)
  }

  /* --------------------------- ERC-001 / ERC-002 ------------------------- */

  const duplicatePairs = new Map<string, Wire>()

  for (const item of resolvedWires) {
    const { wire, a, b } = item

    for (const [side, endpoint] of [
      ['a', a],
      ['b', b],
    ] as const) {
      if (endpoint.problem === 'part-missing') {
        add({
          id: `ERC-001:part-missing:${wire.id}:${side}`,
          ruleId: RULE_IDS.wire,
          severity: 'error',
          title: `Dây #${wire.id} trỏ tới linh kiện không tồn tại`,
          detail: `Đầu dây ${side.toUpperCase()} tham chiếu partId=${endpoint.partId} nhưng linh kiện không có trong sơ đồ.`,
          cause: 'Dữ liệu dây bị lệch với danh sách parts hiện tại (project cũ hoặc part đã bị xóa).',
          suggestedChecks: [
            'Xóa dây này rồi nối lại từ chân linh kiện.',
            'Hoặc mở lại project để đồng bộ parts và wires.',
          ],
          wireId: wire.id,
          relatedPartId: endpoint.partId,
          resolved: false,
        })
      } else if (endpoint.problem === 'part-unknown') {
        add({
          id: `ERC-001:part-unknown:${wire.id}:${side}`,
          ruleId: RULE_IDS.wire,
          severity: 'info',
          title: `Chưa thể xác minh dây #${wire.id}`,
          detail: `Linh kiện "${endpoint.partName ?? endpoint.partId}" không có trong catalog hiện tại.`,
          cause: 'Catalog không có định nghĩa chân cho loại linh kiện này.',
          suggestedChecks: [
            'Kiểm tra lại thư viện linh kiện tùy chỉnh.',
            'Nếu là linh kiện mới, bổ sung định nghĩa chân trước khi tin cậy kết quả ERC.',
          ],
          wireId: wire.id,
          partId: endpoint.partId,
          partName: endpoint.partName,
          resolved: false,
          undetermined: true,
        })
      } else if (endpoint.problem === 'pin-missing') {
        add({
          id: `ERC-001:pin-missing:${wire.id}:${side}`,
          ruleId: RULE_IDS.wire,
          severity: 'error',
          title: `Dây #${wire.id} nối tới chân không tồn tại`,
          detail: `Không tìm thấy chân "${endpoint.label ?? wire[side].pinId ?? '?'}" trên ${endpoint.partName ?? 'linh kiện'}.`,
          cause: 'pinId/pinLabel trong dữ liệu dây không khớp định nghĩa catalog.',
          suggestedChecks: [
            'Xóa dây và nối lại trực tiếp vào chấm chân trên sơ đồ.',
            'Kiểm tra lại model linh kiện đã đúng chưa.',
          ],
          wireId: wire.id,
          partId: endpoint.partId,
          partName: endpoint.partName,
          pinId: wire[side].pinId,
          pinLabel: endpoint.label,
          resolved: false,
        })
      } else if (endpoint.problem === 'pin-ref-missing') {
        add({
          id: `ERC-001:pin-ref-missing:${wire.id}:${side}`,
          ruleId: RULE_IDS.wire,
          severity: 'error',
          title: `Dây #${wire.id} thiếu mã chân`,
          detail: `Đầu dây ${side.toUpperCase()} nối vào ${endpoint.partName ?? 'linh kiện'} nhưng không có pinId/pinLabel.`,
          cause: 'Dây được tạo từ dữ liệu cũ hoặc bị sửa tay thiếu tham chiếu chân.',
          suggestedChecks: [
            'Xóa dây và nối lại từ chân linh kiện.',
            'Không chỉnh sửa trực tiếp file project nếu không cần thiết.',
          ],
          wireId: wire.id,
          partId: endpoint.partId,
          partName: endpoint.partName,
          resolved: false,
        })
      } else if (endpoint.problem === 'breadboard-hole-missing') {
        add({
          id: `ERC-011:hole-missing:${wire.id}:${side}`,
          ruleId: RULE_IDS.breadboard,
          severity: 'info',
          title: `Chưa xác minh được lỗ breadboard của dây #${wire.id}`,
          detail: `Đầu dây ${side.toUpperCase()} trỏ tới breadboard nhưng không khớp lỗ/hàng nào trong model MB-102.`,
          cause: 'Dữ liệu cũ chỉ có tọa độ hoặc nhãn lỗ không hợp lệ.',
          suggestedChecks: [
            'Nối lại dây vào một lỗ breadboard có nhãn.',
            'Hoặc kiểm tra file project có bị sửa tay không.',
          ],
          wireId: wire.id,
          partId: endpoint.partId,
          partName: endpoint.partName,
          pinLabel: endpoint.label,
          resolved: false,
          undetermined: true,
        })
      } else if (!endpoint.pin && endpoint.partId === undefined) {
        const degree = nodeDegree.get(endpoint.node) ?? 0
        if (degree <= 1) {
          add({
            id: `ERC-001:dangling-coord:${wire.id}:${side}`,
            ruleId: RULE_IDS.wire,
            severity: 'warning',
            title: `Đầu dây #${wire.id} đang treo`,
            detail: `Đầu dây ${side.toUpperCase()} không nằm trên chân linh kiện nào và không nối với dây khác.`,
            cause: 'Điểm cuối dây không trùng chân linh kiện hoặc lỗ breadboard đang dùng.',
            suggestedChecks: [
              'Kéo đầu dây vào đúng chân linh kiện.',
              'Hoặc xóa dây nếu đây là dây thừa.',
            ],
            wireId: wire.id,
            resolved: false,
          })
        }
      }
    }

    if (a.node === b.node) {
      add({
        id: `ERC-001:self-loop:${wire.id}`,
        ruleId: RULE_IDS.wire,
        severity: 'error',
        title: `Dây #${wire.id} tự nối vào chính nó`,
        detail: `Hai đầu dây cùng trỏ tới ${a.pin ? describePin(a.pin) : 'một điểm'}.`,
        cause: 'Dây không tạo ra kết nối giữa hai điểm khác nhau.',
        suggestedChecks: [
          'Xóa dây tự vòng.',
          'Nối lại từ chân nguồn/tín hiệu tới đúng chân đích.',
        ],
        wireId: wire.id,
        partId: a.partId,
        partName: a.partName,
        pinId: a.pin?.pin.id,
        pinLabel: a.pin?.pin.label,
        resolved: false,
      })
      continue
    }

    const pairKey = [a.node, b.node].sort().join('|')
    const previous = duplicatePairs.get(pairKey)
    if (previous) {
      add({
        id: `ERC-002:duplicate:${wire.id}`,
        ruleId: RULE_IDS.duplicate,
        severity: 'warning',
        title: `Dây #${wire.id} trùng với dây #${previous.id}`,
        detail: 'Hai dây nối cùng một cặp điểm/chân, không tạo thêm kết nối mới.',
        cause: 'Dây bị tạo lặp (cùng cặp partId/pinId hoặc cùng tọa độ).',
        suggestedChecks: [
          `Giữ lại một dây (ví dụ #${previous.id}) và xóa dây thừa.`,
          'Kiểm tra lại màu dây nếu cần phân biệt nhánh.',
        ],
        wireId: wire.id,
        relatedWireId: previous.id,
        partId: a.partId,
        partName: a.partName,
        pinId: a.pin?.pin.id,
        pinLabel: a.pin?.pin.label,
        resolved: false,
      })
    } else {
      duplicatePairs.set(pairKey, wire)
    }
  }

  /* --------------------------- Connectivity ------------------------------ */

  const parent = new Map<string, string>()

  const findRoot = (node: string): string => {
    if (!parent.has(node)) parent.set(node, node)
    let root = node
    while (parent.get(root) !== root) root = parent.get(root)!
    let current = node
    while (parent.get(current) !== root) {
      const next = parent.get(current)!
      parent.set(current, root)
      current = next
    }
    return root
  }

  const union = (a: string, b: string) => {
    const ra = findRoot(a)
    const rb = findRoot(b)
    if (ra !== rb) parent.set(rb, ra)
  }

  for (const item of resolvedWires) {
    union(item.a.node, item.b.node)
  }

  const connectedPinNodes = new Set<string>()
  for (const item of resolvedWires) {
    if (item.a.pin) connectedPinNodes.add(item.a.node)
    if (item.b.pin) connectedPinNodes.add(item.b.node)
  }

  const netMap = new Map<string, NetInfo>()
  const ensureNet = (root: string): NetInfo => {
    let net = netMap.get(root)
    if (!net) {
      net = { root, pins: [], wires: [] }
      netMap.set(root, net)
    }
    return net
  }

  for (const item of resolvedWires) {
    const net = ensureNet(findRoot(item.a.node))
    net.wires.push(item.wire)
  }

  for (const pin of allPins) {
    if (!connectedPinNodes.has(pin.node)) continue
    const net = ensureNet(findRoot(pin.node))
    net.pins.push(pin)
  }

  const nets = Array.from(netMap.values()).filter((net) => net.wires.length > 0)
  const netByPinNode = new Map<string, NetInfo>()
  for (const net of nets) {
    for (const pin of net.pins) netByPinNode.set(pin.node, net)
  }

  /* ------------------------------ ERC-011 -------------------------------- */

  const netBreadboardGroups = new Map<string, Set<string>>()
  const netBreadboardPart = new Map<string, PlacedPart>()
  for (const item of resolvedWires) {
    const root = findRoot(item.a.node)
    const groups = netBreadboardGroups.get(root) ?? new Set<string>()
    for (const endpoint of [item.a, item.b]) {
      if (!endpoint.breadboardGroup) continue
      groups.add(endpoint.breadboardGroup)
      if (endpoint.partId !== undefined) {
        const part = partById.get(endpoint.partId)
        if (part) netBreadboardPart.set(root, part)
      }
    }
    netBreadboardGroups.set(root, groups)
  }

  for (const [root, groups] of netBreadboardGroups.entries()) {
    const positive = Array.from(groups).find((group) => group.startsWith('rail:') && group.endsWith('pos'))
    const negative = Array.from(groups).find((group) => group.startsWith('rail:') && group.endsWith('neg'))
    if (positive && negative) {
      const part = netBreadboardPart.get(root)
      add({
        id: `ERC-011:rail-short:${root}`,
        ruleId: RULE_IDS.breadboard,
        severity: 'error',
        title: 'Chập rail + và rail − trên breadboard',
        detail: `Net hiện tại nối chung ${positive} và ${negative}.`,
        cause: 'Dây hoặc jumper đang nối trực tiếp hai rail nguồn đối cực của breadboard.',
        suggestedChecks: [
          'Tháo jumper giữa rail + và rail −.',
          'Kiểm tra lại các dây nguồn cắm vào breadboard.',
          'Đo liên tục (continuity) giữa hai rail trước khi cấp nguồn.',
        ],
        partId: part?.id,
        partName: part?.name,
        resolved: false,
      })
    }
  }

  /* ------------------------------ ERC-003 -------------------------------- */

  for (const part of parts) {
    const partPins = pinsByPart.get(part.id)
    if (!partPins || partPins.length === 0) continue

    const connected = partPins.filter((pin) => connectedPinNodes.has(pin.node))

    if (connected.length === 0) {
      /* With zero wires the summary ERC-010 already explains the whole circuit;
         listing every component would be noise. */
      if (wires.length > 0) {
        add({
          id: `ERC-003:isolated:${part.id}`,
          ruleId: RULE_IDS.unconnected,
          severity: 'warning',
          title: `${part.name} chưa được đấu dây`,
          detail: 'Linh kiện có chân nhưng chưa có dây nào nối tới.',
          cause: 'Linh kiện được đặt trên sơ đồ nhưng chưa tham gia topology nào.',
          suggestedChecks: [
            'Nối chân nguồn/GND/tín hiệu cần thiết của linh kiện.',
            'Hoặc xóa linh kiện nếu chỉ đang để tham khảo.',
          ],
          partId: part.id,
          partName: part.name,
          resolved: false,
        })
      }
      continue
    }

    const floatingRequired = partPins.filter(
      (pin) =>
        pin.pin.required &&
        !connectedPinNodes.has(pin.node) &&
        pin.pin.role !== 'GND' &&
        !SUPPLY_ROLES.has(pin.pin.role),
    )

    if (floatingRequired.length > 0) {
      const labels = floatingRequired.map((pin) => pin.pin.label).join(', ')
      add({
        id: `ERC-003:required:${part.id}`,
        ruleId: RULE_IDS.unconnected,
        severity: 'warning',
        title: `${part.name} còn ${floatingRequired.length} chân bắt buộc chưa nối`,
        detail: `Các chân cần nối: ${labels}.`,
        cause: 'Catalog đánh dấu các chân này là required nhưng chưa có dây nối tới.',
        suggestedChecks: [
          `Nối lần lượt: ${labels}.`,
          'Kiểm tra lại chân sau khi xoay/di chuyển linh kiện.',
        ],
        partId: part.id,
        partName: part.name,
        pinId: floatingRequired[0].pin.id,
        pinLabel: floatingRequired[0].pin.label,
        resolved: false,
      })
    }
  }

  /* --------------------------- ERC-004 / ERC-005 ------------------------- */

  for (const part of parts) {
    const partPins = pinsByPart.get(part.id)
    if (!partPins || partPins.length === 0) continue

    const connected = partPins.filter((pin) => connectedPinNodes.has(pin.node))
    if (connected.length === 0) continue

    /* Board nguồn và board vi điều khiển có thể tự cấp qua USB/DC; không
       bắt buộc phải thấy dây nguồn trên sơ đồ để tránh báo động giả. */
    const skipSupplyRequirement = CONTROLLER_TYPES.has(part.type) || part.type === 'battery'

    const supplyPins = partPins.filter((pin) => SUPPLY_ROLES.has(pin.pin.role))
    if (supplyPins.length > 0 && !skipSupplyRequirement) {
      const hasPower = supplyPins.some((pin) => connectedPinNodes.has(pin.node))
      if (!hasPower) {
        add({
          id: `ERC-004:power:${part.id}`,
          ruleId: RULE_IDS.power,
          severity: 'error',
          title: `${part.name} thiếu nguồn cấp`,
          detail: `Chưa có dây nối vào chân nguồn (${supplyPins.map((pin) => pin.pin.label).join(', ')}).`,
          cause: 'Module đã tham gia mạch nhưng rail nguồn của nó chưa được đấu.',
          suggestedChecks: [
            'Nối VCC/5V/3V3 của module vào rail nguồn phù hợp.',
            'Kiểm tra jumper chọn nguồn JP1 trên MKE-B03 nếu dùng shield.',
            'Đo lại điện áp rail trước khi cắm module.',
          ],
          partId: part.id,
          partName: part.name,
          pinId: supplyPins[0].pin.id,
          pinLabel: supplyPins[0].pin.label,
          resolved: false,
        })
      }
    }

    /* LED được kiểm tra chuyên biệt ở ERC-008 (cực anode/cathode). */
    if (part.type === 'led') continue

    const gndPins = partPins.filter((pin) => pin.pin.role === 'GND')
    if (gndPins.length > 0) {
      const hasGround = gndPins.some((pin) => connectedPinNodes.has(pin.node))
      if (!hasGround) {
        add({
          id: `ERC-005:gnd:${part.id}`,
          ruleId: RULE_IDS.ground,
          severity: 'error',
          title: `${part.name} thiếu GND chung`,
          detail: `Chưa có dây nối vào chân mass (${gndPins.map((pin) => pin.pin.label).join(', ')}).`,
          cause: 'Linh kiện đã nối nguồn/tín hiệu nhưng chưa có mass chung.',
          suggestedChecks: [
            'Nối GND/đầu "-" của module về mass chung.',
            'Đảm bảo GND của các board được nối với nhau.',
            'Kiểm tra dây đen/đầu âm có tiếp xúc tốt.',
          ],
          partId: part.id,
          partName: part.name,
          pinId: gndPins[0].pin.id,
          pinLabel: gndPins[0].pin.label,
          resolved: false,
        })
      }
    }
  }

  /* ------------------------------ ERC-006 -------------------------------- */

  const gpioNets = new Map<number, Map<string, NetInfo>>()

  for (const net of nets) {
    const controllerPins = net.pins.filter(isEsp32ControllerPin)
    if (controllerPins.length === 0) continue

    const uniqueGpios = new Map<number, ResolvedPin>()
    for (const pin of controllerPins) {
      if (pin.pin.gpio === undefined) continue
      if (!uniqueGpios.has(pin.pin.gpio)) uniqueGpios.set(pin.pin.gpio, pin)
    }

    for (const [gpio, controllerPin] of uniqueGpios.entries()) {
      const mapForGpio = gpioNets.get(gpio) ?? new Map<string, NetInfo>()
      mapForGpio.set(net.root, net)
      gpioNets.set(gpio, mapForGpio)

      if (gpio >= 6 && gpio <= 11) {
        add({
          id: `ERC-006:flash:${gpio}:${net.root}`,
          ruleId: RULE_IDS.gpio,
          severity: 'error',
          title: `GPIO ${gpio} dành cho Flash SPI`,
          detail: `${describePin(controllerPin)} đang nối ra mạch ngoài; GPIO 6–11 không dùng làm I/O thường.`,
          cause: 'Dải GPIO 6–11 được nối với bộ nhớ Flash trên module ESP32.',
          suggestedChecks: [
            'Chuyển sang GPIO 16/17/18/19/21/22/23/25/26/27/32/33.',
            'Không nối tải hoặc cảm biến vào GPIO 6–11.',
          ],
          partId: controllerPin.part.id,
          partName: controllerPin.part.name,
          pinId: controllerPin.pin.id,
          pinLabel: controllerPin.pin.label,
          resolved: false,
        })
      }

      if (gpio < 0 || gpio > 39) {
        add({
          id: `ERC-006:invalid:${gpio}:${net.root}`,
          ruleId: RULE_IDS.gpio,
          severity: 'error',
          title: `GPIO ${gpio} không hợp lệ`,
          detail: `${describePin(controllerPin)} có số GPIO ngoài dải ESP32.`,
          cause: 'Số GPIO trong catalog hoặc linh kiện tùy chỉnh không hợp lệ.',
          suggestedChecks: [
            'Kiểm tra lại định nghĩa chân của linh kiện.',
            'Chọn GPIO trong dải 0–39 (trừ 6–11).',
          ],
          partId: controllerPin.part.id,
          partName: controllerPin.part.name,
          pinId: controllerPin.pin.id,
          pinLabel: controllerPin.pin.label,
          resolved: false,
        })
      }

      if (gpio === 34 || gpio === 35) {
        const outputTarget = net.pins.find(
          (pin) =>
            pin.part.id !== controllerPin.part.id &&
            (OUTPUT_LOAD_TYPES.has(pin.part.type) ||
              (pin.pin.role === 'DIGITAL_IN' && pin.part.type !== 'mke_s02')),
        )
        if (outputTarget) {
          add({
            id: `ERC-006:input-only:${gpio}:${outputTarget.part.id}:${net.root}`,
            ruleId: RULE_IDS.gpio,
            severity: 'error',
            title: `Dùng GPIO ${gpio} (input-only) cho ngõ ra`,
            detail: `${describePin(controllerPin)} đang nối tới ${describePin(outputTarget)}.`,
            cause: 'GPIO 34/35 trên ESP32 chỉ đọc, không có driver ngõ ra và không có pull-up nội.',
            suggestedChecks: [
              'Chuyển tải/LED/keypad sang GPIO 16/17/25/26/27/32/33.',
              'Chỉ dùng GPIO 34/35 cho cảm biến analog/ngõ vào.',
            ],
            partId: outputTarget.part.id,
            partName: outputTarget.part.name,
            pinId: outputTarget.pin.id,
            pinLabel: outputTarget.pin.label,
            relatedPartId: controllerPin.part.id,
            relatedPartName: controllerPin.part.name,
            resolved: false,
          })
        }
      }

      if (ESP32_STRAPPING_GPIOS.has(gpio)) {
        const target = net.pins.find(
          (pin) =>
            pin.part.id !== controllerPin.part.id &&
            !SUPPLY_ROLES.has(pin.pin.role) &&
            pin.pin.role !== 'GND' &&
            pin.pin.role !== 'PASSIVE',
        )
        if (target) {
          add({
            id: `ERC-006:strapping:${gpio}:${net.root}`,
            ruleId: RULE_IDS.gpio,
            severity: 'warning',
            title: `GPIO ${gpio} là chân strapping khi boot`,
            detail: `${describePin(controllerPin)} đang nối tới ${describePin(target)}.`,
            cause: 'Mức điện áp trên chân strapping lúc reset có thể ảnh hưởng chế độ boot ESP32.',
            suggestedChecks: [
              'Tránh kéo cứng chân strapping xuống GND/3V3 lúc cấp nguồn.',
              'Nếu buộc phải dùng, kiểm tra trạng thái boot sau khi reset.',
            ],
            partId: target.part.id,
            partName: target.part.name,
            pinId: target.pin.id,
            pinLabel: target.pin.label,
            relatedPartId: controllerPin.part.id,
            relatedPartName: controllerPin.part.name,
            resolved: false,
          })
        }
      }
    }
  }

  for (const [gpio, netsForGpio] of gpioNets.entries()) {
    /* I2C bus dùng chung hợp lệ; các quy tắc I2C xử lý riêng. */
    if (gpio === 21 || gpio === 22) continue
    if (netsForGpio.size < 2) continue

    const netList = Array.from(netsForGpio.values())
    const otherNet = netList[1]
    const otherTarget = otherNet.pins.find((pin) => !CONTROLLER_TYPES.has(pin.part.type))
    const detailParts = netList
      .map((net) => {
        const names = net.pins
          .filter((pin) => !CONTROLLER_TYPES.has(pin.part.type))
          .map((pin) => pin.part.name)
        return names.length > 0 ? names.join(', ') : 'chỉ có chân vi điều khiển'
      })
      .join(' ↔ ')

    add({
      id: `ERC-006:conflict:${gpio}`,
      ruleId: RULE_IDS.gpio,
      severity: 'error',
      title: `GPIO ${gpio} bị dùng ở nhiều nhánh`,
      detail: `Cùng GPIO ${gpio} xuất hiện trên ${netList.length} net khác nhau: ${detailParts}.`,
      cause: 'Một chân GPIO vật lý không thể điều khiển/đọc hai nhánh tách rời cùng lúc.',
      suggestedChecks: [
        'Gộp các nhánh nếu chúng thực sự cùng một tín hiệu.',
        'Hoặc tách sang GPIO khác và cập nhật code.',
      ],
      partId: otherTarget?.part.id,
      partName: otherTarget?.part.name,
      pinId: otherTarget?.pin.id,
      pinLabel: otherTarget?.pin.label,
      resolved: false,
    })
  }

  /* ------------------------------ ERC-007 -------------------------------- */

  const controllerSdaNets = new Set<string>()
  const controllerSclNets = new Set<string>()
  const sdaNets = new Set<string>()
  const sclNets = new Set<string>()

  for (const net of nets) {
    const hasSda = netHasRole(net, 'SDA')
    const hasScl = netHasRole(net, 'SCL')

    if (hasSda) sdaNets.add(net.root)
    if (hasScl) sclNets.add(net.root)

    if (hasSda && hasScl) {
      const first = net.pins.find((pin) => pin.pin.role === 'SDA') ?? net.pins[0]
      add({
        id: `ERC-007:sda-scl-short:${net.root}`,
        ruleId: RULE_IDS.i2c,
        severity: 'error',
        title: 'SDA và SCL bị nối chung một net',
        detail: `Net chứa cả SDA lẫn SCL: ${net.pins.map(describePin).join(' ↔ ')}.`,
        cause: 'Hai đường I2C bị chập vào nhau hoặc dây bị nối nhầm.',
        suggestedChecks: [
          'Tách dây SDA và SCL thành hai net riêng.',
          'Kiểm tra lại thứ tự chân trên module I2C.',
        ],
        partId: first?.part.id,
        partName: first?.part.name,
        pinId: first?.pin.id,
        pinLabel: first?.pin.label,
        resolved: false,
      })
    }

    for (const pin of net.pins) {
      if (pin.pin.role === 'SDA' && CONTROLLER_TYPES.has(pin.part.type)) {
        controllerSdaNets.add(net.root)
      }
      if (pin.pin.role === 'SCL' && CONTROLLER_TYPES.has(pin.part.type)) {
        controllerSclNets.add(net.root)
      }
    }
  }

  const i2cParts = parts.filter((part) => {
    const partPins = pinsByPart.get(part.id) ?? []
    return (
      !CONTROLLER_TYPES.has(part.type) &&
      partPins.some((pin) => pin.pin.role === 'SDA') &&
      partPins.some((pin) => pin.pin.role === 'SCL')
    )
  })

  const bh1750Addresses: Array<{ part: PlacedPart; address: string; bus: string }> =
    []

  for (const part of i2cParts) {
    const partPins = pinsByPart.get(part.id) ?? []
    const sdaPin = partPins.find((pin) => pin.pin.role === 'SDA')
    const sclPin = partPins.find((pin) => pin.pin.role === 'SCL')
    if (!sdaPin || !sclPin) continue

    const sdaNet = netByPinNode.get(sdaPin.node)
    const sclNet = netByPinNode.get(sclPin.node)
    if (!sdaNet || !sclNet) continue

    const swapped =
      controllerSclNets.has(sdaNet.root) || controllerSdaNets.has(sclNet.root)

    if (swapped) {
      add({
        id: `ERC-007:swap:${part.id}`,
        ruleId: RULE_IDS.i2c,
        severity: 'error',
        title: `${part.name} bị đảo SDA/SCL`,
        detail: `SDA của module đang vào net SCL của vi điều khiển hoặc ngược lại.`,
        cause: 'Dây SDA và SCL bị hoán đổi tại module hoặc tại shield.',
        suggestedChecks: [
          'Đổi lại dây SDA ↔ SCL.',
          'Đối chiếu nhãn chân trên module với sơ đồ MKE-B03 (SDA=IO21, SCL=IO22).',
        ],
        partId: part.id,
        partName: part.name,
        pinId: sdaPin.pin.id,
        pinLabel: sdaPin.pin.label,
        resolved: false,
      })
    } else if (
      controllerSdaNets.size > 0 &&
      controllerSclNets.size > 0 &&
      !controllerSdaNets.has(sdaNet.root) &&
      !controllerSclNets.has(sclNet.root)
    ) {
      add({
        id: `ERC-007:not-on-bus:${part.id}`,
        ruleId: RULE_IDS.i2c,
        severity: 'warning',
        title: `${part.name} chưa nối tới bus I2C của vi điều khiển`,
        detail: `SDA/SCL của module không cùng net với SDA/SCL của board điều khiển.`,
        cause: 'Bus I2C bị đứt hoặc module đang nối vào nhánh khác.',
        suggestedChecks: [
          'Nối SDA module về SDA của MKE-B03/ESP32.',
          'Nối SCL module về SCL của MKE-B03/ESP32.',
          'Kiểm tra lại các mối nối I2C trên shield.',
        ],
        partId: part.id,
        partName: part.name,
        pinId: sdaPin.pin.id,
        pinLabel: sdaPin.pin.label,
        resolved: false,
      })
    }

    if (part.type === 'bh1750') {
      const addrPin = partPins.find((pin) => pin.pin.id === 'addr')
      const addrNet = addrPin ? netByPinNode.get(addrPin.node) : undefined
      let address = '0x23'
      let known = true

      if (addrNet) {
        const hasGnd = netHasRole(addrNet, 'GND')
        const hasPower = netHasRole(addrNet, 'VCC_3V3') || netHasRole(addrNet, 'VCC_5V')
        if (hasGnd && hasPower) {
          add({
            id: `ERC-007:addr-short:${part.id}`,
            ruleId: RULE_IDS.i2c,
            severity: 'error',
            title: `${part.name} có chân ADDR chập nguồn/GND`,
            detail: 'Net ADDR chứa cả nguồn dương lẫn GND.',
            cause: 'Chân chọn địa chỉ bị nối tắt giữa 3V3 và GND.',
            suggestedChecks: [
              'Chỉ nối ADDR về GND (0x23) hoặc 3V3 (0x5C).',
              'Kiểm tra lại dây ADDR trên module.',
            ],
            partId: part.id,
            partName: part.name,
            pinId: addrPin?.pin.id,
            pinLabel: addrPin?.pin.label,
            resolved: false,
          })
          known = false
        } else if (hasGnd) {
          address = '0x23'
        } else if (hasPower) {
          address = '0x5C'
        } else {
          known = false
          add({
            id: `ERC-007:addr-unknown:${part.id}`,
            ruleId: RULE_IDS.i2c,
            severity: 'info',
            title: `Chưa thể xác minh địa chỉ ${part.name}`,
            detail: 'Chân ADDR có nối dây nhưng không thấy net GND hoặc 3V3 trong dữ liệu hiện tại.',
            cause: 'Catalog chỉ định nghĩa 0x23 khi ADDR=GND và 0x5C khi ADDR=3V3.',
            suggestedChecks: [
              'Đo mức điện áp trên chân ADDR.',
              'Chạy I2C Scanner để xác nhận địa chỉ thực tế.',
            ],
            partId: part.id,
            partName: part.name,
            pinId: addrPin?.pin.id,
            pinLabel: addrPin?.pin.label,
            resolved: false,
            undetermined: true,
          })
        }
      }

      if (known) {
        const bus = `${sdaNet.root}|${sclNet.root}`
        bh1750Addresses.push({ part, address, bus })
      }
    }
  }

  for (let i = 0; i < bh1750Addresses.length; i += 1) {
    for (let j = i + 1; j < bh1750Addresses.length; j += 1) {
      const a = bh1750Addresses[i]
      const b = bh1750Addresses[j]
      if (a.address === b.address && a.bus === b.bus) {
        add({
          id: `ERC-007:addr-conflict:${a.part.id}:${b.part.id}`,
          ruleId: RULE_IDS.i2c,
          severity: 'error',
          title: `Trùng địa chỉ I2C ${a.address}`,
          detail: `${a.part.name} (#${a.part.id}) và ${b.part.name} (#${b.part.id}) cùng địa chỉ trên một bus.`,
          cause: 'Hai BH1750 đang có cùng mức ADDR (hoặc cùng mặc định 0x23).',
          suggestedChecks: [
            'Nối ADDR của một module về GND và module còn lại về 3V3.',
            'Chạy I2C Scanner để xác nhận 0x23 và 0x5C.',
          ],
          partId: b.part.id,
          partName: b.part.name,
          relatedPartId: a.part.id,
          relatedPartName: a.part.name,
          resolved: false,
        })
      }
    }
  }

  const rtcOnBus = i2cParts.filter((part) => part.type === 'mke_m09')
  if (rtcOnBus.length > 1) {
    add({
      id: 'ERC-007:rtc-address',
      ruleId: RULE_IDS.i2c,
      severity: 'error',
      title: 'Nhiều RTC DS1307 trên cùng bus',
      detail: `Có ${rtcOnBus.length} module MKE-M09; DS1307 có địa chỉ cố định 0x68.`,
      cause: 'Không thể dùng hai thiết bị cùng địa chỉ 0x68 trên một bus I2C.',
      suggestedChecks: [
        'Chỉ giữ một RTC trên bus.',
        'Hoặc tách sang bus I2C khác nếu board hỗ trợ.',
      ],
      partId: rtcOnBus[1].id,
      partName: rtcOnBus[1].name,
      relatedPartId: rtcOnBus[0].id,
      relatedPartName: rtcOnBus[0].name,
      resolved: false,
    })
  }

  const lcdOnBus = i2cParts.filter((part) => part.type === 'lcd2004_i2c')
  if (lcdOnBus.length > 1) {
    add({
      id: 'ERC-007:lcd-address',
      ruleId: RULE_IDS.i2c,
      severity: 'warning',
      title: 'Nhiều LCD I2C có thể trùng địa chỉ',
      detail: `Có ${lcdOnBus.length} module LCD2004 I2C; địa chỉ mặc định 0x27/0x3F có thể trùng.`,
      cause: 'PCF8574T cho phép đổi địa chỉ bằng pad A0–A2 nhưng catalog không ghi cấu hình thực tế.',
      suggestedChecks: [
        'Đổi pad địa chỉ trên một module.',
        'Chạy I2C Scanner để kiểm tra 0x27/0x3F.',
      ],
      partId: lcdOnBus[1].id,
      partName: lcdOnBus[1].name,
      relatedPartId: lcdOnBus[0].id,
      relatedPartName: lcdOnBus[0].name,
      resolved: false,
    })
  }

  /* Pull-up I2C: catalog không khai báo điện trở tích hợp, nên chỉ INFO. */
  if (i2cParts.length > 0) {
    const resistorParts = parts.filter((part) => part.type === 'resistor')
    const hasPullUp = (signalNets: Set<string>) =>
      resistorParts.some((resistor) => {
        const resistorPins = pinsByPart.get(resistor.id) ?? []
        if (resistorPins.length < 2) return false
        const firstNet = netByPinNode.get(resistorPins[0].node)
        const secondNet = netByPinNode.get(resistorPins[1].node)
        const firstIsSignal = firstNet ? signalNets.has(firstNet.root) : false
        const secondIsSignal = secondNet ? signalNets.has(secondNet.root) : false
        const firstIsPower = firstNet ? netVoltages(firstNet).size > 0 : false
        const secondIsPower = secondNet ? netVoltages(secondNet).size > 0 : false
        return (firstIsSignal && secondIsPower) || (secondIsSignal && firstIsPower)
      })

    const sdaPullUp = hasPullUp(sdaNets)
    const sclPullUp = hasPullUp(sclNets)

    if (!sdaPullUp || !sclPullUp) {
      const missing = [!sdaPullUp ? 'SDA' : '', !sclPullUp ? 'SCL' : '']
        .filter(Boolean)
        .join('/')
      add({
        id: 'ERC-007:pullup-unknown',
        ruleId: RULE_IDS.i2c,
        severity: 'info',
        title: `Chưa thể xác minh pull-up I2C (${missing})`,
        detail:
          'Không thấy điện trở pull-up rời nối đường I2C lên nguồn trong sơ đồ; catalog cũng không khai báo chắc chắn module nào đã tích hợp pull-up.',
        cause: 'Thiếu dữ liệu để kết luận pull-up đã đủ hay chưa.',
        suggestedChecks: [
          'Kiểm tra module RTC/LCD/BH1750 có điện trở pull-up tích hợp không.',
          'Nếu bus không ổn định, thử 4.7kΩ từ SDA và SCL lên 3.3V.',
          'Chạy I2C Scanner để kiểm tra bus trước khi kết luận lỗi.',
        ],
        resolved: false,
        undetermined: true,
      })
    }
  }

  /* ------------------------------ ERC-008 -------------------------------- */

  for (const part of parts) {
    if (part.type !== 'led') continue
    const partPins = pinsByPart.get(part.id) ?? []
    const anode = partPins.find((pin) => pin.pin.id === 'anode')
    const cathode = partPins.find((pin) => pin.pin.id === 'cathode')
    if (!anode || !cathode) continue

    const anodeNet = netByPinNode.get(anode.node)
    const cathodeNet = netByPinNode.get(cathode.node)

    if (!anodeNet && !cathodeNet) continue

    const reversed =
      (anodeNet ? netHasRole(anodeNet, 'GND') : false) ||
      (cathodeNet ? netVoltages(cathodeNet).size > 0 : false)

    if (reversed) {
      add({
        id: `ERC-008:reversed:${part.id}`,
        ruleId: RULE_IDS.led,
        severity: 'error',
        title: `${part.name} (#${part.id}) bị ngược cực`,
        detail: 'Anode (A/+) đang nối mass hoặc Cathode (K/-) đang nối nguồn dương.',
        cause: 'LED phân cực: Anode phải về phía nguồn/tín hiệu dương, Cathode về GND.',
        suggestedChecks: [
          'Đảo lại hai chân Anode và Cathode.',
          'Nhìn dấu vạch phẳng trên thân LED để xác định Cathode.',
        ],
        partId: part.id,
        partName: part.name,
        pinId: cathode.pin.id,
        pinLabel: cathode.pin.label,
        resolved: false,
      })
      continue
    }

    if (anodeNet && !cathodeNet) {
      add({
        id: `ERC-008:cathode-open:${part.id}`,
        ruleId: RULE_IDS.led,
        severity: 'warning',
        title: `${part.name} (#${part.id}) chưa nối Cathode`,
        detail: 'Chân K(-) chưa có dây nối tới mass hoặc điểm chung.',
        cause: 'LED chưa có đường hoàn dòng về GND.',
        suggestedChecks: [
          'Nối Cathode về GND (trực tiếp hoặc qua điện trở hạn dòng).',
          'Kiểm tra lại hướng LED.',
        ],
        partId: part.id,
        partName: part.name,
        pinId: cathode.pin.id,
        pinLabel: cathode.pin.label,
        resolved: false,
      })
    }

    if (cathodeNet && !anodeNet) {
      add({
        id: `ERC-008:anode-open:${part.id}`,
        ruleId: RULE_IDS.led,
        severity: 'warning',
        title: `${part.name} (#${part.id}) chưa nối Anode`,
        detail: 'Chân A(+) chưa có dây nối tới GPIO hoặc nguồn qua điện trở.',
        cause: 'LED chưa có đường cấp dòng.',
        suggestedChecks: [
          'Nối Anode tới GPIO qua điện trở hạn dòng.',
          'Kiểm tra lại hướng LED.',
        ],
        partId: part.id,
        partName: part.name,
        pinId: anode.pin.id,
        pinLabel: anode.pin.label,
        resolved: false,
      })
    }

    if (anodeNet) {
      const drivers = anodeNet.pins.filter(
        (pin) => isEsp32ControllerPin(pin) || SUPPLY_ROLES.has(pin.pin.role),
      )
      const resistorPins = [
        ...anodeNet.pins.filter((pin) => pin.part.type === 'resistor'),
        ...(cathodeNet
          ? cathodeNet.pins.filter((pin) => pin.part.type === 'resistor')
          : []),
      ]

      if (drivers.length > 0 && resistorPins.length === 0) {
        add({
          id: `ERC-008:missing-resistor:${part.id}`,
          ruleId: RULE_IDS.led,
          severity: 'warning',
          title: `${part.name} (#${part.id}) thiếu điện trở hạn dòng`,
          detail: `${describePin(drivers[0])} nối trực tiếp vào LED mà không thấy điện trở trên nhánh.`,
          cause: 'LED rời cần điện trở nối tiếp để giới hạn dòng; catalog ghi LED 5mm cần 220–330Ω.',
          suggestedChecks: [
            'Thêm điện trở 220–330Ω nối tiếp với LED.',
            'Dùng công cụ Tính toán Kỹ thuật để chọn giá trị theo nguồn.',
          ],
          partId: part.id,
          partName: part.name,
          pinId: anode.pin.id,
          pinLabel: anode.pin.label,
          relatedPartId: drivers[0].part.id,
          relatedPartName: drivers[0].part.name,
          resolved: false,
        })
      }

      for (const resistorPin of resistorPins) {
        const resistorPinsOfPart =
          pinsByPart.get(resistorPin.part.id)?.filter(
            (pin) => pin.part.id === resistorPin.part.id,
          ) ?? []
        const otherPin = resistorPinsOfPart.find(
          (pin) => pin.pin.id !== resistorPin.pin.id,
        )
        const otherNet = otherPin ? netByPinNode.get(otherPin.node) : undefined
        const sameNet = otherNet ? otherNet.root === anodeNet.root : false

        if (sameNet) {
          add({
            id: `ERC-008:resistor-short:${part.id}:${resistorPin.part.id}`,
            ruleId: RULE_IDS.led,
            severity: 'warning',
            title: `Điện trở hạn dòng của ${part.name} bị nối tắt`,
            detail: `Hai chân điện trở #${resistorPin.part.id} cùng nằm trên một net.`,
            cause: 'Điện trở không còn nằm nối tiếp trên đường dòng của LED.',
            suggestedChecks: [
              'Đấu lại một chân điện trở về GPIO/nguồn và chân còn lại về LED.',
              'Kiểm tra lại dây nối quanh điện trở.',
            ],
            partId: part.id,
            partName: part.name,
            resolved: false,
          })
        } else if (otherNet) {
          const otherIsDriver =
            otherNet.pins.some(
              (pin) => isEsp32ControllerPin(pin) || SUPPLY_ROLES.has(pin.pin.role),
            ) || netHasRole(otherNet, 'GND')
          if (!otherIsDriver) {
            add({
              id: `ERC-008:resistor-open:${part.id}:${resistorPin.part.id}`,
              ruleId: RULE_IDS.led,
              severity: 'warning',
              title: `Điện trở hạn dòng của ${part.name} chưa khép mạch`,
              detail: `Đầu còn lại của điện trở #${resistorPin.part.id} chưa nối tới GPIO, nguồn hoặc GND.`,
              cause: 'Nhánh LED chưa có đường cấp/hoàn dòng hoàn chỉnh.',
              suggestedChecks: [
                'Nối đầu còn lại của điện trở tới GPIO hoặc GND tùy cách mắc.',
                'Kiểm tra lại toàn bộ nhánh LED.',
              ],
              partId: part.id,
              partName: part.name,
              resolved: false,
            })
          }
        }
      }
    }
  }

  /* ------------------------------ ERC-009 -------------------------------- */

  for (const net of nets) {
    const supplyPins = net.pins.filter((pin) => SUPPLY_ROLES.has(pin.pin.role))
    const gndPins = net.pins.filter((pin) => pin.pin.role === 'GND')
    const voltages = netVoltages(net)

    if (supplyPins.length > 0 && gndPins.length > 0) {
      add({
        id: `ERC-009:power-short:${net.root}`,
        ruleId: RULE_IDS.voltage,
        severity: 'error',
        title: 'Chập nguồn xuống GND',
        detail: `Net nối chung nguồn và mass: ${net.pins.map(describePin).join(' ↔ ')}.`,
        cause: 'Dây nguồn đang chạm trực tiếp vào đường GND.',
        suggestedChecks: [
          'Ngắt nguồn ngay trước khi kiểm tra tiếp.',
          'Tách dây nguồn khỏi mass và nối lại đúng chân.',
          'Đo liên tục (continuity) giữa rail nguồn và GND.',
        ],
        partId: supplyPins[0].part.id,
        partName: supplyPins[0].part.name,
        pinId: supplyPins[0].pin.id,
        pinLabel: supplyPins[0].pin.label,
        resolved: false,
      })
    } else if (voltages.has('5V') && voltages.has('3.3V')) {
      add({
        id: `ERC-009:rail-mismatch:${net.root}`,
        ruleId: RULE_IDS.voltage,
        severity: 'error',
        title: 'Nối chung rail 5V và 3.3V',
        detail: `Net chứa cả chân 5V lẫn 3.3V: ${net.pins.map(describePin).join(' ↔ ')}.`,
        cause: 'Hai mức nguồn khác nhau bị đấu chung, có thể hỏng module 3.3V.',
        suggestedChecks: [
          'Tách rail 5V và 3.3V thành hai net riêng.',
          'Kiểm tra lại jumper JP1 và các header nguồn trên MKE-B03.',
        ],
        partId: supplyPins[0].part.id,
        partName: supplyPins[0].part.name,
        pinId: supplyPins[0].pin.id,
        pinLabel: supplyPins[0].pin.label,
        resolved: false,
      })
    }

    if (voltages.has('5V')) {
      const espPin = net.pins.find(isEsp32ControllerPin)
      if (espPin) {
        add({
          id: `ERC-009:gpio-5v:${net.root}`,
          ruleId: RULE_IDS.voltage,
          severity: 'error',
          title: 'Đưa 5V trực tiếp vào GPIO ESP32',
          detail: `${describePin(espPin)} đang cùng net với rail 5V.`,
          cause: 'GPIO ESP32 chỉ chịu logic 3.3V (catalog ghi rõ "3.3VDC tolerant").',
          suggestedChecks: [
            'Không nối 5V vào GPIO.',
            'Dùng mạch chia áp hoặc level shifter nếu tín hiệu là 5V.',
            'Đo lại điện áp trên chân GPIO trước khi cấp nguồn.',
          ],
          partId: espPin.part.id,
          partName: espPin.part.name,
          pinId: espPin.pin.id,
          pinLabel: espPin.pin.label,
          resolved: false,
        })
      }

      const keypadPin = net.pins.find((pin) => pin.part.type === 'keypad4x4')
      if (keypadPin) {
        add({
          id: `ERC-009:keypad-5v:${net.root}`,
          ruleId: RULE_IDS.voltage,
          severity: 'warning',
          title: 'Đưa 5V vào bàn phím ma trận 3.3V',
          detail: `${describePin(keypadPin)} đang cùng net với rail 5V.`,
          cause: 'Catalog ghi keypad quét ma trận 3.3V trên ESP32.',
          suggestedChecks: [
            'Chỉ dùng mức 3.3V cho các chân keypad.',
            'Kiểm tra lại rail cấp cho keypad.',
          ],
          partId: keypadPin.part.id,
          partName: keypadPin.part.name,
          pinId: keypadPin.pin.id,
          pinLabel: keypadPin.pin.label,
          resolved: false,
        })
      }
    }

    const acPins = net.pins.filter(
      (pin) => pin.pin.voltage === '220VAC' || pin.pin.role.startsWith('AC_'),
    )
    if (acPins.length > 0) {
      // Tiếp điểm khô COM/NO/NC của relay MKE-M05 có thể đóng/ngắt tải 5V DC (như module LED 5V)
      // miễn là không nối chung với chân GPIO/I2C/ADC/3.3V/GND logic.
      const isSafe5vRelayLoadNet =
        acPins.every((pin) => pin.part.type === 'mke_m05') &&
        net.pins.every(
          (pin) =>
            acPins.includes(pin) ||
            AC_SAFE_TYPES.has(pin.part.type) ||
            pin.pin.role === 'VCC_5V' ||
            (pin.part.type === 'mke_m01' && (pin.pin.id === 'vcc' || pin.pin.id === 'sig')),
        )

      const nonAcPins = isSafe5vRelayLoadNet
        ? []
        : net.pins.filter(
            (pin) =>
              !acPins.includes(pin) &&
              !AC_SAFE_TYPES.has(pin.part.type) &&
              !pin.pin.role.startsWith('AC_'),
          )
      if (nonAcPins.length > 0) {
        add({
          id: `ERC-009:ac-isolation:${net.root}`,
          ruleId: RULE_IDS.voltage,
          severity: 'error',
          title: 'Vi phạm cách ly 220VAC',
          detail: `Net AC đang chung với mạch điều khiển: ${nonAcPins.map(describePin).join(', ')}.`,
          cause: 'Tiếp điểm AC của relay phải cách ly với logic DC/GPIO.',
          suggestedChecks: [
            'Chỉ đấu 220VAC qua COM/NO của relay và tải.',
            'Không nối bất kỳ chân GPIO/GND logic nào vào net AC.',
            'Kiểm tra rãnh cách ly trên MKE-M05.',
          ],
          partId: nonAcPins[0].part.id,
          partName: nonAcPins[0].part.name,
          pinId: nonAcPins[0].pin.id,
          pinLabel: nonAcPins[0].pin.label,
          resolved: false,
        })
      }
    }
  }

  /* Supply compatibility per catalog (only explicit requirements). */
  for (const part of parts) {
    const requirement = SUPPLY_REQUIREMENTS[part.type]
    if (!requirement) continue

    const partPins = pinsByPart.get(part.id) ?? []
    const supplyPins = partPins.filter((pin) => SUPPLY_ROLES.has(pin.pin.role))
    const connectedSupply = supplyPins.filter((pin) => connectedPinNodes.has(pin.node))
    if (connectedSupply.length === 0) continue

    const actual = new Set<'5V' | '3.3V'>()
    for (const pin of connectedSupply) {
      const net = netByPinNode.get(pin.node)
      if (!net) continue
      for (const voltage of netVoltages(net)) actual.add(voltage)
    }
    if (actual.size === 0) continue
    if (actual.has('5V') && requirement.accepts.includes('5V')) continue
    if (actual.has('5V') && !requirement.accepts.includes('5V')) {
      add({
        id: `ERC-009:supply-5v:${part.id}`,
        ruleId: RULE_IDS.voltage,
        severity: 'error',
        title: `${part.name} không nhận nguồn 5V`,
        detail: requirement.note,
        cause: 'Module được cấp mức nguồn ngoài dải catalog ghi nhận.',
        suggestedChecks: [
          'Kiểm tra lại rail cấp cho module.',
          'Dùng đúng mức nguồn ghi trong catalog.',
        ],
        partId: part.id,
        partName: part.name,
        pinId: connectedSupply[0].pin.id,
        pinLabel: connectedSupply[0].pin.label,
        resolved: false,
      })
      continue
    }
    if (actual.size === 1 && actual.has('3.3V') && !requirement.accepts.includes('3.3V')) {
      add({
        id: `ERC-009:supply-3v3:${part.id}`,
        ruleId: RULE_IDS.voltage,
        severity: 'warning',
        title: `${part.name} đang được cấp 3.3V`,
        detail: requirement.note,
        cause: 'Catalog ghi module cần 5V nhưng net nguồn hiện tại chỉ có 3.3V.',
        suggestedChecks: [
          'Cấp 5V đúng theo catalog nếu module yêu cầu.',
          'Kiểm tra jumper JP1/nguồn EX-5V trên MKE-B03.',
        ],
        partId: part.id,
        partName: part.name,
        pinId: connectedSupply[0].pin.id,
        pinLabel: connectedSupply[0].pin.label,
        resolved: false,
      })
    }
  }

  /* ------------------------------ ERC-010 -------------------------------- */

  for (const net of nets) {
    if (net.pins.some((pin) => SUPPLY_ROLES.has(pin.pin.role) || pin.pin.role === 'GND')) {
      continue
    }

    const drivers = net.pins.filter((pin) => {
      if (pin.pin.role === 'SDA' || pin.pin.role === 'SCL') return false
      if (isEsp32ControllerPin(pin)) {
        return pin.pin.role !== 'ADC_INPUT'
      }
      return pin.pin.direction === 'OUT' && !PASSIVE_TYPES.has(pin.part.type)
    })

    const distinctDrivers: ResolvedPin[] = []
    const seenGpio = new Set<number>()
    for (const driver of drivers) {
      if (isEsp32ControllerPin(driver) && driver.pin.gpio !== undefined) {
        if (seenGpio.has(driver.pin.gpio)) continue
        seenGpio.add(driver.pin.gpio)
      }
      distinctDrivers.push(driver)
    }

    if (distinctDrivers.length > 1) {
      const first = distinctDrivers[0]
      const second = distinctDrivers[1]
      add({
        id: `ERC-010:output-conflict:${net.root}`,
        ruleId: RULE_IDS.output,
        severity: 'error',
        title: 'Hai ngõ ra nối chung một net',
        detail: `${describePin(first)} và ${describePin(second)} cùng điều khiển một net.`,
        cause: 'Hai driver (GPIO/ngõ ra cảm biến) đấu chung có thể tranh chấp mức logic.',
        suggestedChecks: [
          'Tách hai ngõ ra thành hai net riêng.',
          'Nếu cần chia sẻ bus, chỉ dùng các chân open-drain/high-Z phù hợp.',
          'Kiểm tra lại dây tín hiệu bị nối nhầm.',
        ],
        partId: second.part.id,
        partName: second.part.name,
        pinId: second.pin.id,
        pinLabel: second.pin.label,
        relatedPartId: first.part.id,
        relatedPartName: first.part.name,
        resolved: false,
      })
    }
  }

  /* Circuit completeness summaries, deliberately conservative. */
  if (wires.length === 0) {
    add({
      id: 'ERC-010:no-wires',
      ruleId: RULE_IDS.output,
      severity: 'warning',
      title: 'Mạch chưa có dây nối',
      detail: `Có ${parts.length} linh kiện nhưng chưa có dây nào để kiểm tra kết nối.`,
      cause: 'Topology rỗng nên không thể xác minh nguồn, GND, GPIO hay bus I2C.',
      suggestedChecks: [
        'Nối dây giữa các chân cần thiết.',
        'Hoặc nạp sơ đồ mẫu để có mạch tham chiếu.',
      ],
      resolved: false,
    })
  } else {
    const crossPartNets = nets.filter(
      (net) => new Set(net.pins.map((pin) => pin.part.id)).size >= 2,
    )
    if (crossPartNets.length === 0) {
      add({
        id: 'ERC-010:no-cross-part-net',
        ruleId: RULE_IDS.output,
        severity: 'warning',
        title: 'Chưa có kết nối giữa hai linh kiện',
        detail: 'Tất cả dây hiện tại chỉ nối trong cùng một linh kiện hoặc đầu dây treo.',
        cause: 'Chưa hình thành net liên linh kiện để kiểm tra mạch hoàn chỉnh.',
        suggestedChecks: [
          'Nối tín hiệu/nguồn/GND giữa các linh kiện.',
          'Kiểm tra lại đầu dây đã vào đúng chân chưa.',
        ],
        resolved: false,
      })
    }
  }

  const controllerParts = parts.filter((part) => CONTROLLER_TYPES.has(part.type))
  if (controllerParts.length === 0) {
    add({
      id: 'ERC-010:no-controller',
      ruleId: RULE_IDS.output,
      severity: 'info',
      title: 'Chưa có vi điều khiển trong sơ đồ',
      detail: 'Chỉ có thể kiểm tra kết nối cục bộ, chưa thể xác minh điều khiển GPIO/I2C.',
      cause: 'Không tìm thấy Vietduino ESP32, MKE-B03 hoặc Arduino trong parts.',
      suggestedChecks: [
        'Thêm Vietduino ESP32 hoặc MKE-B03 nếu mạch cần điều khiển.',
        'Nếu đây chỉ là mạch nguồn/tải, bỏ qua thông báo này.',
      ],
      resolved: false,
      undetermined: true,
    })
  }

  const hasAnySupplyPin = parts.some((part) =>
    (pinsByPart.get(part.id) ?? []).some((pin) => SUPPLY_ROLES.has(pin.pin.role)),
  )
  const hasSupplyNet = nets.some((net) =>
    net.pins.some((pin) => SUPPLY_ROLES.has(pin.pin.role)),
  )
  if (hasAnySupplyPin && !hasSupplyNet && wires.length > 0) {
    add({
      id: 'ERC-010:no-supply-net',
      ruleId: RULE_IDS.output,
      severity: 'info',
      title: 'Chưa thấy rail nguồn trong sơ đồ',
      detail: 'Không có net nào chứa chân VCC 5V/3.3V đã nối dây.',
      cause: 'Board có thể đang được cấp qua USB/DC ngoài sơ đồ, hoặc rail nguồn chưa được vẽ.',
      suggestedChecks: [
        'Nếu board cấp nguồn qua USB, có thể bỏ qua thông báo này.',
        'Nếu không, nối rail 5V/3V3 và GND giữa các board.',
      ],
      resolved: false,
      undetermined: true,
    })
  }

  if (!issues.some((issue) => issue.severity === 'error' || issue.severity === 'warning')) {
    add({
      id: 'ERC-010:pass',
      ruleId: RULE_IDS.output,
      severity: 'info',
      title: 'Không phát hiện lỗi hoặc cảnh báo',
      detail:
        'Các quy tắc ERC-001…ERC-011 đã chạy trên topology hiện tại. Các mục "chưa thể xác minh" (nếu có) cần kiểm tra thực tế.',
      cause: 'Không có vi phạm topology nào được phát hiện từ dữ liệu hiện có.',
      suggestedChecks: [
        'Vẫn nên đo điện áp/dòng thực tế trước khi cấp nguồn.',
        'Kiểm tra các thông báo INFO còn lại để biết phần chưa đủ dữ liệu.',
      ],
      resolved: true,
    })
  }

  issues.sort((a, b) => {
    const severityDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
    if (severityDiff !== 0) return severityDiff
    return a.ruleId.localeCompare(b.ruleId)
  })

  return issues
}

/* ==========================================================================
   Preset builder (unchanged Phase 1–3 behavior)
   ========================================================================== */

export function buildPresetChrysanthemumCircuit(
  catalog: HardwareComponent[],
  profile: HardwareProfile,
): { parts: PlacedPart[]; wires: Wire[] } {
  const mkPart = (
    id: number,
    type: string,
    x: number,
    y: number,
    customName?: string,
  ): PlacedPart => {
    const def = findComponentByType(catalog, type)
    return {
      id,
      type,
      name: customName || def?.name || type,
      model: def?.model,
      x,
      y,
      rotation: 0,
      pins: def?.pins.length || 0,
    }
  }

  // Sơ đồ nối dây hoàn thiện thực tế:
  // ESP32 + LCD2004 (0x27) + RTC (0x68) + 2×BH1750 (0x23/0x5C) + Relay 5V (IO18) + 2×LED 5V + Keypad 4×4
  const esp32 = mkPart(1001, 'vietduino_esp32', 110, 235, 'Vietduino ESP32')
  const lcd = mkPart(1002, 'lcd2004_i2c', 90, 25, 'LCD2004 I2C (0x27)')
  const rtc = mkPart(1003, 'mke_m09', 360, 30, 'RTC DS1307/3231 (0x68)')
  const keypad = mkPart(1004, 'keypad4x4', 600, 25, 'Bàn phím 4×4')

  const sensorType = profile === 'mkes02_led' ? 'mke_s02' : 'bh1750'
  const sensor1 = mkPart(
    1005,
    sensorType,
    90,
    465,
    sensorType === 'bh1750' ? 'BH1750 #1 (0x23)' : 'MKE-S02 LDR #1',
  )
  const sensor2 = mkPart(
    1006,
    sensorType,
    300,
    465,
    sensorType === 'bh1750' ? 'BH1750 #2 (0x5C)' : 'MKE-S02 LDR #2',
  )

  const relay = mkPart(1007, 'mke_m05', 450, 255, 'Module Relay 5V (IO18)')
  const led1 = mkPart(1008, 'mke_m01', 690, 220, 'Module LED 5V #1')
  const led2 = mkPart(1009, 'mke_m01', 690, 385, 'Module LED 5V #2')

  const parts = [esp32, lcd, rtc, keypad, sensor1, sensor2, relay, led1, led2]

  const wires: Wire[] = []
  let wid = 2001
  const connect = (
    pA: PlacedPart,
    pinIdA: string,
    pB: PlacedPart,
    pinIdB: string,
    color: string,
  ) => {
    const defA = findComponentByType(catalog, pA.type)
    const defB = findComponentByType(catalog, pB.type)
    const pinA = defA?.pins.find((p) => p.id === pinIdA)
    const pinB = defB?.pins.find((p) => p.id === pinIdB)
    if (!pinA || !pinB) return
    const posA = getPinAbsolutePosition(catalog, pA, pinA)
    const posB = getPinAbsolutePosition(catalog, pB, pinB)
    wires.push({
      id: wid++,
      color,
      a: { ...posA, partId: pA.id, pinId: pinA.id, pinLabel: pinA.label },
      b: { ...posB, partId: pB.id, pinId: pinB.id, pinLabel: pinB.label },
    })
  }

  // 1. LCD2004 I2C (0x27) -> 5V, GND, SDA(21), SCL(22)
  connect(lcd, 'vcc', esp32, '5v', '#e5484d')
  connect(lcd, 'gnd', esp32, 'gnd', '#4b5563')
  connect(lcd, 'sda', esp32, 'sda', '#eab308')
  connect(lcd, 'scl', esp32, 'scl', '#22c55e')

  // 2. RTC DS1307/DS3231 (0x68) -> 5V, GND, SDA(21), SCL(22)
  connect(rtc, '5v', esp32, '5v', '#e5484d')
  connect(rtc, 'gnd', esp32, 'gnd', '#4b5563')
  connect(rtc, 'sda', esp32, 'sda', '#eab308')
  connect(rtc, 'scl', esp32, 'scl', '#22c55e')

  // 3. 2× Cảm biến ánh sáng BH1750 (0x23 & 0x5C, 3.3V, chung bus I2C)
  if (sensorType === 'bh1750') {
    connect(sensor1, 'vcc', esp32, '3v3', '#f97316')
    connect(sensor1, 'gnd', esp32, 'gnd', '#4b5563')
    connect(sensor1, 'sda', esp32, 'sda', '#eab308')
    connect(sensor1, 'scl', esp32, 'scl', '#22c55e')
    connect(sensor1, 'addr', esp32, 'gnd', '#64748b') // ADD -> GND => 0x23

    connect(sensor2, 'vcc', esp32, '3v3', '#f97316')
    connect(sensor2, 'gnd', esp32, 'gnd', '#4b5563')
    connect(sensor2, 'sda', esp32, 'sda', '#eab308')
    connect(sensor2, 'scl', esp32, 'scl', '#22c55e')
    connect(sensor2, 'addr', esp32, '3v3', '#f97316') // ADD -> 3.3V => 0x5C
  } else {
    connect(sensor1, 'sig', esp32, 'io35', '#38bdf8')
    connect(sensor1, 'vcc', esp32, '5v', '#e5484d')
    connect(sensor1, 'gnd', esp32, 'gnd', '#4b5563')

    connect(sensor2, 'sig', esp32, 'io34', '#38bdf8')
    connect(sensor2, 'vcc', esp32, '5v', '#e5484d')
    connect(sensor2, 'gnd', esp32, 'gnd', '#4b5563')
  }

  // 4. Module Relay 5V (6 chân) -> điều khiển GPIO18, đóng ngắt đồng bộ 2 LED 5V qua COM/NO
  connect(relay, 'vcc', esp32, '5v', '#e5484d')
  connect(relay, 'gnd', esp32, 'gnd', '#4b5563')
  connect(relay, 'sig', esp32, 'io18', '#3b82f6')

  connect(relay, 'com', esp32, '5v', '#e5484d')
  connect(relay, 'no', led1, 'vcc', '#06b6d4')
  connect(relay, 'no', led1, 'sig', '#06b6d4')
  connect(relay, 'no', led2, 'vcc', '#06b6d4')
  connect(relay, 'no', led2, 'sig', '#06b6d4')
  connect(led1, 'gnd', esp32, 'gnd', '#4b5563')
  connect(led2, 'gnd', esp32, 'gnd', '#4b5563')

  // 5. Bàn phím ma trận 4×4 (đủ 8 chân: R1..R4 = 13,14,27,26 | C1..C4 = 25,33,32,23)
  connect(keypad, 'r1', esp32, 'io13', '#a855f7')
  connect(keypad, 'r2', esp32, 'io14', '#a855f7')
  connect(keypad, 'r3', esp32, 'io27', '#a855f7')
  connect(keypad, 'r4', esp32, 'io26', '#a855f7')
  connect(keypad, 'c1', esp32, 'io25', '#ec4899')
  connect(keypad, 'c2', esp32, 'io33', '#ec4899')
  connect(keypad, 'c3', esp32, 'io32', '#ec4899')
  connect(keypad, 'c4', esp32, 'io23', '#ec4899')

  return { parts, wires }
}
