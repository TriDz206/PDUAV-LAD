import { findComponentByType } from '../data/hardwareCatalog'
import type { HardwareComponent, PinDef } from '../types/lab'
import type { CircuitPlan, PlannedComponent, PlannedSignalSpec, SignalBusKind } from './circuitPlanner'

/* ==========================================================================
   Phase 1 · Pin Mapping Engine
   --------------------------------------------------------------------------
   Ánh xạ các yêu cầu kết nối trong `CircuitPlan` sang đúng cặp chân thật
   (`PinDef`) từ `hardwareCatalog`:
   - Kiểm tra GPIO (tránh Flash 6–11, tránh Input-only 34/35/36/39 cho output
     hoặc 1-Wire/pull-up, ưu tiên GPIO sạch trước strapping 0/2/5/12/15).
   - Kiểm tra bus I2C, SPI, UART theo đúng chân khai báo trong catalog.
   - Kiểm tra tương thích điện áp nguồn và mức logic (ESP32 3.3V tolerant).
   - Phát hiện xung đột chân và xung đột địa chỉ I2C.
   - Không tự suy đoán thông số/chân chưa có trong catalog.
   ========================================================================== */

export interface PinAssignment {
  id: string
  netName: string
  signalKind: SignalBusKind
  fromRefId: string
  fromComponentName: string
  fromPinId: string
  fromPinLabel: string
  fromGpio?: number
  toRefId: string
  toComponentName: string
  toPinId: string
  toPinLabel: string
  voltage: string
  color: string
  note: string
}

export interface PinMappingIssue {
  code:
    | 'PIN_CONFLICT'
    | 'GPIO_EXHAUSTED'
    | 'GPIO_UNSAFE'
    | 'VOLTAGE_MISMATCH'
    | 'BUS_UNSUPPORTED'
    | 'I2C_ADDRESS_CONFLICT'
    | 'CATALOG_DATA_MISSING'
  severity: 'error' | 'warning' | 'info'
  message: string
  refId?: string
  pinId?: string
  undetermined?: boolean
}

export interface BusCapabilityReport {
  i2c: { available: boolean; sdaPin?: string; sclPin?: string; devices: string[] }
  spi: { available: boolean; sckPin?: string; misoPin?: string; mosiPin?: string; note: string }
  uart: { available: boolean; rxPin?: string; txPin?: string; note: string }
}

export interface PinMappingResult {
  valid: boolean
  assignments: PinAssignment[]
  gpioUsage: Array<{ refId: string; pinId: string; pinLabel: string; gpio?: number; owner: string }>
  busReport: BusCapabilityReport
  conflicts: PinMappingIssue[]
  warnings: PinMappingIssue[]
}

const ESP32_FLASH_GPIOS = new Set([6, 7, 8, 9, 10, 11])
const ESP32_INPUT_ONLY_GPIOS = new Set([34, 35, 36, 39])
const ESP32_STRAPPING_GPIOS = new Set([0, 2, 5, 12, 15])

/** Thứ tự ưu tiên chọn GPIO sạch trên Vietduino ESP32 / MKE-B03 (tránh I2C 21/22, tránh Input-only, tránh Strapping). */
const PREFERRED_ESP32_GPIO_ORDER = [16, 17, 13, 33, 25, 26, 27, 14, 18, 19, 23]

const WIRE_COLOR_BY_KIND: Record<SignalBusKind, string> = {
  POWER_5V: '#ef4444',
  POWER_3V3: '#f97316',
  GND: '#1f2937',
  I2C_SDA: '#eab308',
  I2C_SCL: '#22c55e',
  I2C_ADDR: '#64748b',
  SPI: '#06b6d4',
  UART: '#ec4899',
  GPIO_OUT: '#3b82f6',
  GPIO_BIDIR: '#2563eb',
  GPIO_IN: '#8b5cf6',
  ADC_INPUT: '#38bdf8',
  SERIES_PASSIVE: '#f59e0b',
}

function isEsp32Like(catalogType: string): boolean {
  return catalogType === 'vietduino_esp32' || catalogType === 'mke_b03'
}

/**
 * Kiểm tra tương thích điện áp dựa trên trường `voltage` thật trong `PinDef`.
 * Trả về `undetermined` nếu dữ liệu không đủ để kết luận (không suy đoán).
 */
export function checkPinVoltageCompatibility(
  sourcePin: PinDef,
  targetPin: PinDef,
  sourceType: string,
  targetType: string,
): { compatible: boolean; undetermined?: boolean; reason?: string } {
  if (!sourcePin.voltage || !targetPin.voltage) {
    return {
      compatible: false,
      undetermined: true,
      reason: `Thiếu khai báo điện áp cho chân ${sourcePin.label} hoặc ${targetPin.label} trong catalog.`,
    }
  }

  if (sourcePin.voltage === 'PASSIVE' || targetPin.voltage === 'PASSIVE') {
    return { compatible: true }
  }

  // Bảo vệ cách ly AC 220V
  if (sourcePin.voltage === '220VAC' || targetPin.voltage === '220VAC') {
    if (sourcePin.voltage === '220VAC' && targetPin.voltage === '220VAC') {
      return { compatible: true }
    }
    return {
      compatible: false,
      reason: `Không thể nối trực tiếp chân 220VAC với mức điện áp thấp (${sourcePin.voltage} ↔ ${targetPin.voltage}).`,
    }
  }

  // Bảo vệ cực nguồn vs GND
  const isSourceSupply = sourcePin.role === 'VCC_5V' || sourcePin.role === 'VCC_3V3'
  const isTargetSupply = targetPin.role === 'VCC_5V' || targetPin.role === 'VCC_3V3'
  if ((isSourceSupply && targetPin.role === 'GND') || (isTargetSupply && sourcePin.role === 'GND')) {
    return {
      compatible: false,
      reason: `Xung đột cực nguồn: không được nối ${sourcePin.label} (${sourcePin.voltage}) trực tiếp vào ${targetPin.label} (GND).`,
    }
  }

  // Nối nguồn với nguồn: phải cùng mức điện áp
  if (isSourceSupply && isTargetSupply && sourcePin.voltage !== targetPin.voltage) {
    return {
      compatible: false,
      reason: `Lệch rail nguồn: ${sourcePin.label} (${sourcePin.voltage}) không khớp ${targetPin.label} (${targetPin.voltage}).`,
    }
  }

  // Bảo vệ chân IO ESP32 3.3V không nhận nguồn 5V trực tiếp
  if (isEsp32Like(sourceType) && sourcePin.gpio !== undefined && targetPin.voltage === '5V') {
    return {
      compatible: false,
      reason: `Chân GPIO ${sourcePin.label} của ESP32 chỉ chịu 3.3V, không được nối vào mức 5V (${targetPin.label}).`,
    }
  }
  if (isEsp32Like(targetType) && targetPin.gpio !== undefined && sourcePin.voltage === '5V') {
    return {
      compatible: false,
      reason: `Chân GPIO ${targetPin.label} của ESP32 chỉ chịu 3.3V, không được nối vào mức 5V (${sourcePin.label}).`,
    }
  }

  // Tương thích chuẩn 3.3V / 3.3V/5V / 0V
  if (sourcePin.voltage === targetPin.voltage) return { compatible: true }
  if (sourcePin.voltage === '3.3V/5V' && (targetPin.voltage === '3.3V' || targetPin.voltage === '5V')) {
    return { compatible: true }
  }
  if (targetPin.voltage === '3.3V/5V' && (sourcePin.voltage === '3.3V' || sourcePin.voltage === '5V')) {
    return { compatible: true }
  }
  // Cho phép ADDR (3.3V input) kéo về GND (0V) để chọn địa chỉ I2C
  if (targetPin.id === 'addr' && sourcePin.role === 'GND') return { compatible: true }

  return {
    compatible: false,
    reason: `Không tương thích mức điện áp giữa ${sourcePin.label} (${sourcePin.voltage}) và ${targetPin.label} (${targetPin.voltage}).`,
  }
}

/**
 * Đánh giá khả năng bus I2C / SPI / UART từ đúng danh sách PinDef của board điều khiển.
 */
export function inspectControllerBuses(
  controllerDef: HardwareComponent | undefined,
  i2cDevices: string[],
): BusCapabilityReport {
  if (!controllerDef) {
    return {
      i2c: { available: false, devices: i2cDevices },
      spi: { available: false, note: 'Không có vi điều khiển trong catalog.' },
      uart: { available: false, note: 'Không có vi điều khiển trong catalog.' },
    }
  }

  const sda = controllerDef.pins.find((p) => p.role === 'SDA')
  const scl = controllerDef.pins.find((p) => p.role === 'SCL')

  // SPI trên Vietduino ESP32 (VSPI chuẩn: SCK=IO18, MISO=IO19, MOSI=IO23 — chỉ xác nhận khi đủ 3 chân trong catalog)
  const sck = controllerDef.pins.find((p) => p.gpio === 18)
  const miso = controllerDef.pins.find((p) => p.gpio === 19)
  const mosi = controllerDef.pins.find((p) => p.gpio === 23)
  const hasSpi = isEsp32Like(controllerDef.type) && Boolean(sck && miso && mosi)

  // UART2 trên Vietduino ESP32 (RX2=IO16, TX2=IO17 — chỉ xác nhận khi cả 2 chân có trong catalog)
  const rx2 = controllerDef.pins.find((p) => p.gpio === 16)
  const tx2 = controllerDef.pins.find((p) => p.gpio === 17)
  const hasUart2 = isEsp32Like(controllerDef.type) && Boolean(rx2 && tx2)

  return {
    i2c: {
      available: Boolean(sda && scl),
      sdaPin: sda?.label,
      sclPin: scl?.label,
      devices: i2cDevices,
    },
    spi: hasSpi
      ? {
          available: true,
          sckPin: sck?.label,
          misoPin: miso?.label,
          mosiPin: mosi?.label,
          note: 'VSPI khả dụng qua D13(18)/D12(19)/D11(23); chân CS chọn từ GPIO trống.',
        }
      : {
          available: false,
          note: 'Catalog hiện tại không khai báo đủ chân SPI cho board này.',
        },
    uart: hasUart2
      ? {
          available: true,
          rxPin: rx2?.label,
          txPin: tx2?.label,
          note: 'UART2 khả dụng qua D2(16)/D3(17) khi không dùng làm Digital OUT.',
        }
      : {
          available: false,
          note: 'Catalog hiện tại không khai báo chân UART TX/RX riêng cho board này.',
        },
  }
}

/**
 * Ánh xạ toàn bộ tín hiệu và nguồn trong `CircuitPlan` sang chân linh kiện thật.
 */
export function mapCircuitPins(
  plan: CircuitPlan,
  catalog: HardwareComponent[],
): PinMappingResult {
  const conflicts: PinMappingIssue[] = []
  const warnings: PinMappingIssue[] = []
  const assignments: PinAssignment[] = []

  const compByRef = new Map<string, PlannedComponent>()
  const defByRef = new Map<string, HardwareComponent>()

  for (const comp of plan.components) {
    compByRef.set(comp.refId, comp)
    const def = findComponentByType(catalog, comp.catalogType)
    if (def) {
      defByRef.set(comp.refId, def)
    } else {
      conflicts.push({
        code: 'CATALOG_DATA_MISSING',
        severity: 'error',
        message: `Không tìm thấy định nghĩa linh kiện "${comp.catalogType}" trong catalog.`,
        refId: comp.refId,
      })
    }
  }

  // Kiểm tra xung đột địa chỉ I2C trước khi nối
  const i2cDeviceComps = plan.components.filter((c) => c.interfaceKind === 'I2C')
  const bh1750s = i2cDeviceComps.filter((c) => c.catalogType === 'bh1750')
  if (bh1750s.length > 2) {
    conflicts.push({
      code: 'I2C_ADDRESS_CONFLICT',
      severity: 'error',
      message: `BH1750 chỉ hỗ trợ tối đa 2 địa chỉ (0x23 và 0x5C); có ${bh1750s.length} module nên sẽ trùng địa chỉ.`,
      refId: bh1750s[2].refId,
    })
  }
  const rtcs = i2cDeviceComps.filter((c) => c.catalogType === 'mke_m09')
  if (rtcs.length > 1) {
    conflicts.push({
      code: 'I2C_ADDRESS_CONFLICT',
      severity: 'error',
      message: `RTC DS1307 có địa chỉ cố định 0x68; không thể gắn ${rtcs.length} module trên cùng bus I2C.`,
      refId: rtcs[1].refId,
    })
  }

  const hubRefId = plan.components.some((c) => c.refId === 'shield_1')
    ? 'shield_1'
    : plan.controllerRefId
  const hubDef = hubRefId ? defByRef.get(hubRefId) : undefined
  const busReport = inspectControllerBuses(
    hubDef,
    i2cDeviceComps.map((c) => c.name),
  )

  // Lưu các chân sở hữu độc quyền: key = `${refId}:${pinId}` -> owner label
  const allocatedExclusivePins = new Map<string, string>()
  const gpioUsage: PinMappingResult['gpioUsage'] = []

  const isExclusiveAllocated = (refId: string, pinId: string) =>
    allocatedExclusivePins.has(`${refId}:${pinId}`)

  const allocateExclusive = (refId: string, pin: PinDef, owner: string) => {
    allocatedExclusivePins.set(`${refId}:${pin.id}`, owner)
    gpioUsage.push({
      refId,
      pinId: pin.id,
      pinLabel: pin.label,
      gpio: pin.gpio,
      owner,
    })
  }

  const pickControllerPin = (
    sourceRefId: string,
    sourceDef: HardwareComponent,
    signal: PlannedSignalSpec,
  ): PinDef | null => {
    const isEsp = isEsp32Like(sourceDef.type)

    // 1. Nguồn / GND / I2C (chia sẻ được nhiều thiết bị)
    if (signal.kind === 'POWER_3V3') {
      return sourceDef.pins.find((p) => p.role === 'VCC_3V3') ?? null
    }
    if (signal.kind === 'POWER_5V') {
      return sourceDef.pins.find((p) => p.role === 'VCC_5V') ?? null
    }
    if (signal.kind === 'GND') {
      return sourceDef.pins.find((p) => p.role === 'GND') ?? null
    }
    if (signal.kind === 'I2C_SDA') {
      return sourceDef.pins.find((p) => p.role === 'SDA') ?? null
    }
    if (signal.kind === 'I2C_SCL') {
      return sourceDef.pins.find((p) => p.role === 'SCL') ?? null
    }
    if (signal.kind === 'I2C_ADDR') {
      if (signal.tieToRail === '3.3V') {
        return sourceDef.pins.find((p) => p.role === 'VCC_3V3') ?? null
      }
      return sourceDef.pins.find((p) => p.role === 'GND') ?? null
    }
    if (signal.kind === 'SERIES_PASSIVE') {
      return sourceDef.pins.find((p) => p.id === signal.preferredSourcePinId) ?? null
    }

    // 2. Nếu có chân chỉ định cụ thể và chưa bị chiếm
    if (signal.preferredSourcePinId) {
      const explicit = sourceDef.pins.find((p) => p.id === signal.preferredSourcePinId)
      if (explicit && !isExclusiveAllocated(sourceRefId, explicit.id)) {
        return explicit
      }
    }

    // 3. Kênh ADC
    if (signal.kind === 'ADC_INPUT') {
      const adcCandidates = sourceDef.pins.filter(
        (p) =>
          (p.role === 'ADC_INPUT' || (isEsp && p.gpio === 33)) &&
          !isExclusiveAllocated(sourceRefId, p.id),
      )
      return adcCandidates[0] ?? null
    }

    // 4. GPIO (Output / Bidir / Input)
    const eligibleGpios = sourceDef.pins.filter((p) => {
      if (isExclusiveAllocated(sourceRefId, p.id)) return false
      if (p.role !== 'GPIO' && p.role !== 'DIGITAL_OUT') return false
      if (isEsp && p.gpio !== undefined) {
        if (ESP32_FLASH_GPIOS.has(p.gpio)) return false
        if ((signal.requiresOutputCapable || signal.requiresPullUp) && ESP32_INPUT_ONLY_GPIOS.has(p.gpio)) {
          return false
        }
      }
      return true
    })

    if (eligibleGpios.length === 0) return null

    if (isEsp) {
      eligibleGpios.sort((a, b) => {
        const ga = a.gpio ?? 999
        const gb = b.gpio ?? 999
        const aStrap = ESP32_STRAPPING_GPIOS.has(ga) ? 1 : 0
        const bStrap = ESP32_STRAPPING_GPIOS.has(gb) ? 1 : 0
        if (aStrap !== bStrap) return aStrap - bStrap
        const idxA = PREFERRED_ESP32_GPIO_ORDER.indexOf(ga)
        const idxB = PREFERRED_ESP32_GPIO_ORDER.indexOf(gb)
        const rankA = idxA === -1 ? 999 : idxA
        const rankB = idxB === -1 ? 999 : idxB
        return rankA - rankB
      })
    }

    return eligibleGpios[0]
  }

  let assignIdx = 1
  for (const signal of plan.signals) {
    const sourceComp = compByRef.get(signal.sourceRefId)
    const targetComp = compByRef.get(signal.targetRefId)
    const sourceDef = defByRef.get(signal.sourceRefId)
    const targetDef = defByRef.get(signal.targetRefId)

    if (!sourceComp || !targetComp || !sourceDef || !targetDef) {
      conflicts.push({
        code: 'CATALOG_DATA_MISSING',
        severity: 'error',
        message: `Thiếu dữ liệu linh kiện nguồn hoặc đích cho tín hiệu "${signal.description}".`,
        refId: signal.targetRefId,
      })
      continue
    }

    const targetPin = targetDef.pins.find((p) => p.id === signal.targetPinId)
    if (!targetPin) {
      conflicts.push({
        code: 'CATALOG_DATA_MISSING',
        severity: 'error',
        message: `Không tìm thấy chân "${signal.targetPinId}" trên ${targetComp.name} trong catalog.`,
        refId: targetComp.refId,
        pinId: signal.targetPinId,
      })
      continue
    }

    const sourcePin = pickControllerPin(signal.sourceRefId, sourceDef, signal)
    if (!sourcePin) {
      const code =
        signal.kind === 'I2C_SDA' || signal.kind === 'I2C_SCL' || signal.kind === 'SPI' || signal.kind === 'UART'
          ? 'BUS_UNSUPPORTED'
          : signal.kind === 'POWER_3V3' || signal.kind === 'POWER_5V'
            ? 'VOLTAGE_MISMATCH'
            : 'GPIO_EXHAUSTED'
      conflicts.push({
        code,
        severity: 'error',
        message: `Không tìm được chân phù hợp trên ${sourceComp.name} cho ${targetComp.name}.${targetPin.label} (${signal.description}).`,
        refId: targetComp.refId,
        pinId: targetPin.id,
      })
      continue
    }

    // Kiểm tra tương thích điện áp theo đúng dữ liệu catalog
    const vCheck = checkPinVoltageCompatibility(
      sourcePin,
      targetPin,
      sourceDef.type,
      targetDef.type,
    )
    if (!vCheck.compatible) {
      conflicts.push({
        code: vCheck.undetermined ? 'CATALOG_DATA_MISSING' : 'VOLTAGE_MISMATCH',
        severity: 'error',
        message: vCheck.reason ?? `Không thể xác minh điện áp giữa ${sourcePin.label} và ${targetPin.label}.`,
        refId: targetComp.refId,
        pinId: targetPin.id,
        undetermined: vCheck.undetermined,
      })
      continue
    }

    // Cảnh báo nếu buộc phải dùng chân strapping trên ESP32
    if (
      isEsp32Like(sourceDef.type) &&
      sourcePin.gpio !== undefined &&
      ESP32_STRAPPING_GPIOS.has(sourcePin.gpio) &&
      (signal.kind === 'GPIO_OUT' || signal.kind === 'GPIO_BIDIR' || signal.kind === 'GPIO_IN')
    ) {
      warnings.push({
        code: 'GPIO_UNSAFE',
        severity: 'warning',
        message: `Chân ${sourcePin.label} (GPIO${sourcePin.gpio}) là chân strapping ESP32; kiểm tra trạng thái lúc khởi động.`,
        refId: sourceComp.refId,
        pinId: sourcePin.id,
      })
    }

    // Đánh dấu chiếm dụng độc quyền cho GPIO / ADC (không khóa nguồn/GND/I2C chia sẻ)
    const isSharedNet =
      signal.kind === 'POWER_3V3' ||
      signal.kind === 'POWER_5V' ||
      signal.kind === 'GND' ||
      signal.kind === 'I2C_SDA' ||
      signal.kind === 'I2C_SCL' ||
      signal.kind === 'I2C_ADDR' ||
      signal.kind === 'SERIES_PASSIVE'

    if (!isSharedNet) {
      const ownerLabel = `${targetComp.name}.${targetPin.label}`
      allocateExclusive(signal.sourceRefId, sourcePin, ownerLabel)
    }

    const netName =
      signal.kind === 'POWER_3V3'
        ? 'NET_3V3'
        : signal.kind === 'POWER_5V'
          ? 'NET_5V'
          : signal.kind === 'GND'
            ? 'NET_GND'
            : signal.kind === 'I2C_SDA'
              ? 'NET_I2C_SDA'
              : signal.kind === 'I2C_SCL'
                ? 'NET_I2C_SCL'
                : signal.kind === 'I2C_ADDR'
                  ? signal.tieToRail === '3.3V'
                    ? 'NET_3V3'
                    : 'NET_GND'
                  : signal.kind === 'SERIES_PASSIVE'
                    ? `NET_LED_SERIES_${targetComp.instanceIndex}`
                    : `NET_${sourcePin.id.toUpperCase()}_${targetComp.refId.toUpperCase()}`

    assignments.push({
      id: `assign_${assignIdx++}`,
      netName,
      signalKind: signal.kind,
      fromRefId: sourceComp.refId,
      fromComponentName: sourceComp.name,
      fromPinId: sourcePin.id,
      fromPinLabel: sourcePin.label,
      fromGpio: sourcePin.gpio,
      toRefId: targetComp.refId,
      toComponentName: targetComp.name,
      toPinId: targetPin.id,
      toPinLabel: targetPin.label,
      voltage: sourcePin.voltage === 'PASSIVE' ? targetPin.voltage : sourcePin.voltage,
      color:
        signal.kind === 'I2C_ADDR' && signal.tieToRail === '3.3V'
          ? '#f97316'
          : WIRE_COLOR_BY_KIND[signal.kind],
      note: signal.description,
    })
  }

  return {
    valid: conflicts.length === 0 && assignments.length > 0,
    assignments,
    gpioUsage,
    busReport,
    conflicts,
    warnings,
  }
}
