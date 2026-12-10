import { findComponentByType } from '../data/hardwareCatalog'
import type { HardwareComponent } from '../types/lab'

/* ==========================================================================
   Phase 1 · Circuit Planner
   --------------------------------------------------------------------------
   Tiếp nhận yêu cầu thiết kế mạch bằng tiếng Việt (hoặc song ngữ kỹ thuật),
   phân tích chức năng, chọn linh kiện trực tiếp từ `hardwareCatalog`, xác
   định rail nguồn, tín hiệu và danh sách kết nối dự kiến.

   Nguyên tắc kỹ thuật:
   - Chỉ chọn linh kiện có thật trong catalog được truyền vào.
   - Không suy đoán thông số hoặc tự thay thế linh kiện chưa có trong catalog.
   - Khi yêu cầu nhắc tới linh kiện/giao thức chưa có trong catalog, ghi nhận
     rõ vào `unresolvedItems` thay vì tạo kết nối giả.
   ========================================================================== */

export type SignalBusKind =
  | 'POWER_3V3'
  | 'POWER_5V'
  | 'GND'
  | 'I2C_SDA'
  | 'I2C_SCL'
  | 'I2C_ADDR'
  | 'SPI'
  | 'UART'
  | 'GPIO_OUT'
  | 'GPIO_BIDIR'
  | 'GPIO_IN'
  | 'ADC_INPUT'
  | 'SERIES_PASSIVE'

export interface PlannedComponent {
  /** Định danh logic ổn định trong bản kế hoạch, ví dụ `mcu_1`, `bh1750_1`. */
  refId: string
  catalogType: string
  name: string
  model: string
  role: 'controller' | 'shield' | 'sensor' | 'display' | 'actuator' | 'input' | 'passive' | 'power'
  supplyVoltage: '3.3V' | '5V' | '3.3V/5V' | 'PASSIVE' | 'UNKNOWN'
  interfaceKind: 'MCU' | 'I2C' | '1-WIRE' | 'ANALOG' | 'DIGITAL' | 'MATRIX' | 'PASSIVE' | 'POWER'
  instanceIndex: number
  notes?: string
}

export interface PlannedPowerRail {
  rail: '3.3V' | '5V' | 'GND'
  sourceRefId: string
  sourcePinId: string
  consumers: Array<{ refId: string; pinId: string; pinLabel: string }>
}

export interface PlannedSignalSpec {
  id: string
  kind: SignalBusKind
  description: string
  sourceRefId: string
  targetRefId: string
  targetPinId: string
  preferredSourcePinId?: string
  requiredVoltage: '3.3V' | '5V' | '3.3V/5V' | '0V' | 'PASSIVE'
  /** true nếu chân điều khiển cần xuất mức logic (không được gắn IO34/35). */
  requiresOutputCapable?: boolean
  /** true nếu chân cần kéo lên nội (tránh IO34/35). */
  requiresPullUp?: boolean
  /** Gợi ý cấu hình bổ sung, ví dụ địa chỉ I2C 0x23/0x5C cho BH1750. */
  tieToRail?: 'GND' | '3.3V'
}

export interface CircuitPlan {
  rawRequest: string
  normalizedRequest: string
  summary: string
  functionalBlocks: string[]
  controllerRefId: string | null
  components: PlannedComponent[]
  powerRails: PlannedPowerRail[]
  signals: PlannedSignalSpec[]
  plannedConnectionList: string[]
  warnings: string[]
  unresolvedItems: string[]
}

/** Bỏ dấu tiếng Việt và chuẩn hóa chữ thường để khớp từ khóa ổn định. */
export function normalizeVietnameseText(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

function extractQuantity(normalized: string, patterns: RegExp[], maxCount = 4): number {
  for (const pattern of patterns) {
    const match = pattern.exec(normalized)
    if (match && match[1]) {
      const value = Number.parseInt(match[1], 10)
      if (Number.isInteger(value) && value >= 1) {
        return Math.min(value, maxCount)
      }
    }
  }
  return 1
}

function detectSupplyVoltage(comp: HardwareComponent): PlannedComponent['supplyVoltage'] {
  const has3v3 = comp.pins.some((p) => p.role === 'VCC_3V3')
  const has5v = comp.pins.some((p) => p.role === 'VCC_5V')
  if (has3v3 && has5v) return '3.3V/5V'
  if (has3v3) return '3.3V'
  if (has5v) return '5V'
  if (comp.pins.every((p) => p.role === 'PASSIVE' || p.role === 'GND' || p.role === 'DIGITAL_IN' || p.role === 'GPIO')) {
    return 'PASSIVE'
  }
  return 'UNKNOWN'
}

function detectUnknownHardwareMentions(normalized: string): string[] {
  const unknownCatalogTokens: Array<{ regex: RegExp; label: string }> = [
    { regex: /\bdht11\b/, label: 'DHT11 (chưa có trong catalog; hiện có DHT22)' },
    { regex: /\bbmp280\b|\bbme280\b/, label: 'BMP280/BME280 (chưa có trong catalog)' },
    { regex: /\boled\b|\bssd1306\b/, label: 'Màn hình OLED SSD1306 (chưa có trong catalog; hiện có LCD2004 I2C)' },
    { regex: /\bds3231\b/, label: 'RTC DS3231 (chưa có trong catalog; dự án hiện dùng MKE-M09 DS1307)' },
    { regex: /\bl298n?\b|\bservo\b|\bstepper\b|\bdong co\b/, label: 'Driver động cơ / Servo / L298N (chưa có trong catalog)' },
    { regex: /\bhc-?sr04\b|\bsieu am\b/, label: 'Cảm biến siêu âm HC-SR04 (chưa có trong catalog)' },
    { regex: /\blora\b|\bsx1278\b|\bnrf24\b|\bsd card\b|\bthe nho\b|\brc522\b|\brfid\b/, label: 'Module SPI (LoRa / RFID / SD Card) chưa có trong catalog' },
    { regex: /\bsim800\b|\bgps\b|\bneo-?6m\b|\bhc-?05\b|\buart\b/, label: 'Module UART rời chưa có trong catalog' },
    { regex: /\bmq-?2\b|\bmq-?135\b|\bkhi gas\b/, label: 'Cảm biến khí gas MQ-2/MQ-135 (chưa có trong catalog)' },
  ]

  const missing: string[] = []
  for (const item of unknownCatalogTokens) {
    if (item.regex.test(normalized)) {
      missing.push(item.label)
    }
  }
  return missing
}

/**
 * Phân tích yêu cầu bằng tiếng Việt và lập kế hoạch mạch điện tử từ `catalog`.
 */
export function planCircuitFromRequest(
  request: string,
  catalog: HardwareComponent[],
): CircuitPlan {
  const rawRequest = request.trim()
  const normalized = normalizeVietnameseText(rawRequest)

  const components: PlannedComponent[] = []
  const functionalBlocks: string[] = []
  const warnings: string[] = []
  const unresolvedItems = detectUnknownHardwareMentions(normalized)

  if (!normalized) {
    return {
      rawRequest,
      normalizedRequest: normalized,
      summary: 'Chưa nhập yêu cầu thiết kế mạch.',
      functionalBlocks: [],
      controllerRefId: null,
      components: [],
      powerRails: [],
      signals: [],
      plannedConnectionList: [],
      warnings: ['Hãy nhập mô tả mạch điện cần thiết kế (ví dụ: "Mạch ESP32 + BH1750").'],
      unresolvedItems: [],
    }
  }

  // 1. Chọn vi điều khiển chính từ catalog
  const wantsArduino = /\barduino\b|\buno\b/.test(normalized) && !/\besp32\b|\bvietduino\b/.test(normalized)
  const wantsShield = /\bmke-?b03\b|\bshield\b|\bmach de\b/.test(normalized)
  const controllerType = wantsArduino ? 'arduino' : 'vietduino_esp32'
  const controllerDef = findComponentByType(catalog, controllerType)

  let controllerRefId: string | null = null
  if (controllerDef) {
    controllerRefId = 'mcu_1'
    components.push({
      refId: controllerRefId,
      catalogType: controllerDef.type,
      name: controllerDef.name,
      model: controllerDef.model,
      role: 'controller',
      supplyVoltage: detectSupplyVoltage(controllerDef),
      interfaceKind: 'MCU',
      instanceIndex: 1,
    })
    functionalBlocks.push(`Vi điều khiển: ${controllerDef.name}`)
  } else {
    unresolvedItems.push(`Không tìm thấy vi điều khiển (${controllerType}) trong catalog.`)
  }

  // Nếu người dùng yêu cầu thêm MKE-B03 IO Shield
  let wiringHubRefId = controllerRefId
  if (wantsShield && !wantsArduino) {
    const shieldDef = findComponentByType(catalog, 'mke_b03')
    if (shieldDef) {
      components.push({
        refId: 'shield_1',
        catalogType: shieldDef.type,
        name: shieldDef.name,
        model: shieldDef.model,
        role: 'shield',
        supplyVoltage: detectSupplyVoltage(shieldDef),
        interfaceKind: 'MCU',
        instanceIndex: 1,
        notes: 'Cắm chồng trực tiếp lên Vietduino ESP32; kiểm tra jumper JP1 = 5V',
      })
      functionalBlocks.push('Mạch đế mở rộng: MKE-B03 IO Shield')
      wiringHubRefId = 'shield_1'
    } else {
      unresolvedItems.push('Không tìm thấy MKE-B03 IO Shield trong catalog.')
    }
  }

  // Helper thêm linh kiện có kiểm tra catalog
  const addFromCatalog = (
    catalogType: string,
    prefix: string,
    role: PlannedComponent['role'],
    interfaceKind: PlannedComponent['interfaceKind'],
    count = 1,
    note?: string,
  ): PlannedComponent[] => {
    const def = findComponentByType(catalog, catalogType)
    if (!def) {
      unresolvedItems.push(`Linh kiện "${catalogType}" không tồn tại trong catalog hiện tại.`)
      return []
    }
    const created: PlannedComponent[] = []
    for (let i = 1; i <= count; i += 1) {
      const item: PlannedComponent = {
        refId: `${prefix}_${i}`,
        catalogType: def.type,
        name: count > 1 ? `${def.name} #${i}` : def.name,
        model: def.model,
        role,
        supplyVoltage: detectSupplyVoltage(def),
        interfaceKind,
        instanceIndex: i,
        notes: note,
      }
      components.push(item)
      created.push(item)
    }
    return created
  }

  // 2. Phát hiện các khối cảm biến, hiển thị, đầu ra, nhập liệu
  const wantsBh1750 = /\bbh1750\b|\bgy-?302\b|\bcam bien anh sang\b|\bdo lux\b|\blux\b/.test(normalized)
    && !/\bldr\b|\bquang tro\b|\bmke-?s02\b/.test(normalized)
  const wantsExplicitBh1750 = /\bbh1750\b|\bgy-?302\b/.test(normalized)

  if (wantsBh1750 || wantsExplicitBh1750) {
    const qty = extractQuantity(normalized, [
      /(\d+)\s*x?\s*(?:cam bien\s*)?(?:anh sang\s*)?bh1750/,
      /(\d+)\s*(?:cam bien anh sang|gy-?302)/,
    ], 2)
    addFromCatalog('bh1750', 'bh1750', 'sensor', 'I2C', qty)
    functionalBlocks.push(`Cảm biến ánh sáng I2C: ${qty}× BH1750`)
  }

  const wantsLdr = /\bmke-?s02\b|\bldr\b|\bquang tro\b/.test(normalized)
  if (wantsLdr) {
    const qty = extractQuantity(normalized, [
      /(\d+)\s*x?\s*(?:cam bien\s*)?(?:quang tro\s*)?(?:mke-?s02|ldr)/,
      /(\d+)\s*quang tro/,
    ], 2)
    addFromCatalog('mke_s02', 'ldr', 'sensor', 'ANALOG', qty)
    functionalBlocks.push(`Cảm biến quang trở Analog: ${qty}× MKE-S02`)
  }

  const wantsDht22 = /\bdht22\b|\bam2302\b|\bnhiet do\b|\bdo am\b/.test(normalized)
  if (wantsDht22) {
    const qty = extractQuantity(normalized, [
      /(\d+)\s*x?\s*(?:cam bien\s*)?(?:nhiet do\s*do am\s*)?(?:dht22|am2302)/,
    ], 2)
    addFromCatalog('dht22', 'dht22', 'sensor', '1-WIRE', qty)
    functionalBlocks.push(`Cảm biến nhiệt độ & độ ẩm 1-Wire: ${qty}× DHT22`)
  }

  const wantsRtc = /\brtc\b|\bds1307\b|\bmke-?m09\b|\bdong ho thoi gian thuc\b/.test(normalized)
  if (wantsRtc) {
    addFromCatalog('mke_m09', 'rtc', 'sensor', 'I2C', 1)
    functionalBlocks.push('Đồng hồ thời gian thực I2C: MKE-M09 (DS1307, 0x68)')
  }

  const wantsLcd = /\blcd\b|\blcd2004\b|\blcd1602\b|\bman hinh\b|\bpcf8574\b/.test(normalized)
  if (wantsLcd) {
    if (/\blcd1602\b/.test(normalized)) {
      warnings.push('Catalog hiện có LCD2004 I2C (PCF8574T); đã chọn LCD2004 I2C cùng chuẩn giao tiếp I2C 4 chân (GND/VCC/SDA/SCL).')
    }
    addFromCatalog('lcd2004_i2c', 'lcd', 'display', 'I2C', 1)
    functionalBlocks.push('Hiển thị I2C: LCD2004 + PCF8574T (0x27/0x3F)')
  }

  const wantsKeypad = /\bkeypad\b|\bban phim\b|\b4x4\b/.test(normalized)
  if (wantsKeypad) {
    addFromCatalog('keypad4x4', 'keypad', 'input', 'MATRIX', 1)
    functionalBlocks.push('Nhập liệu ma trận: Keypad 4×4')
  }

  const wantsMkeLed = /\bmke-?m01\b|\bmodule led\b/.test(normalized)
  const wantsRelay = /\brelay\b|\bmke-?m05\b|\bdong ngat\b|\bden ac\b/.test(normalized)
  const wantsDiscreteLed =
    !wantsMkeLed &&
    (/\bled\b|\bden bao\b/.test(normalized) || (/\bdien tro\b|\bresistor\b/.test(normalized) && /\bled\b/.test(normalized)))
  const wantsResistorOnly = !wantsDiscreteLed && /\bdien tro\b|\bresistor\b/.test(normalized)

  if (wantsMkeLed) {
    const qty = extractQuantity(normalized, [
      /(\d+)\s*x?\s*(?:module\s*)?(?:led\s*)?mke-?m01/,
      /(\d+)\s*module led/,
    ], 2)
    addFromCatalog('mke_m01', 'mke_led', 'actuator', 'DIGITAL', qty)
    functionalBlocks.push(`Đầu ra số: ${qty}× Module LED MKE-M01`)
  }

  if (wantsDiscreteLed) {
    const qty = extractQuantity(normalized, [
      /(\d+)\s*x?\s*(?:den\s*)?led\b/,
    ], 3)
    const leds = addFromCatalog('led', 'led', 'actuator', 'DIGITAL', qty, 'Mắc nối tiếp điện trở hạn dòng 220–330Ω')
    const resistors = addFromCatalog('resistor', 'res', 'passive', 'PASSIVE', leds.length, 'Điện trở hạn dòng LED (220–330Ω)')
    if (leds.length > 0 && resistors.length === leds.length) {
      functionalBlocks.push(`Đầu ra LED rời + Điện trở hạn dòng: ${leds.length} nhánh`)
    }
  } else if (wantsResistorOnly) {
    addFromCatalog('resistor', 'res', 'passive', 'PASSIVE', 1)
    functionalBlocks.push('Linh kiện thụ động: Điện trở')
  }

  if (wantsRelay) {
    const qty = extractQuantity(normalized, [
      /(\d+)\s*x?\s*(?:mach\s*)?(?:relay\s*)?(?:mke-?m05|relay)/,
    ], 2)
    addFromCatalog('mke_m05', 'relay', 'actuator', 'DIGITAL', qty)
    functionalBlocks.push(`Đóng cắt tải: ${qty}× Relay MKE-M05`)
  }

  const wantsButton = /\bnut nhan\b|\bbutton\b|\bcong tac nhan\b/.test(normalized)
  if (wantsButton) {
    const qty = extractQuantity(normalized, [/(\d+)\s*x?\s*(?:nut nhan|button)/], 2)
    addFromCatalog('button', 'btn', 'input', 'DIGITAL', qty)
    functionalBlocks.push(`Ngõ vào số: ${qty}× Nút nhấn`)
  }

  const wantsPot = /\bbien tro\b|\bchiet ap\b|\bpotentiometer\b/.test(normalized)
  if (wantsPot) {
    addFromCatalog('pot', 'pot', 'sensor', 'ANALOG', 1)
    functionalBlocks.push('Ngõ vào tương tự: Biến trở 10kΩ')
  }

  if (/\bbreadboard\b|\bbang cam\b/.test(normalized)) {
    addFromCatalog('breadboard', 'bb', 'passive', 'PASSIVE', 1)
    functionalBlocks.push('Bảng mạch thử nghiệm: Breadboard MB-102')
  }

  if (components.length <= 1 && unresolvedItems.length === 0) {
    warnings.push(
      'Chưa phát hiện module ngoại vi cụ thể trong yêu cầu. Hãy nêu rõ linh kiện cần kết nối (ví dụ: BH1750, LCD I2C, LED và điện trở, DHT22, MKE-M09, MKE-M05...).',
    )
  }

  // 3. Xây dựng danh sách rail nguồn & yêu cầu tín hiệu dựa trên đúng PinDef trong catalog
  const powerRailsMap: Record<'3.3V' | '5V' | 'GND', PlannedPowerRail> = {
    '3.3V': {
      rail: '3.3V',
      sourceRefId: wiringHubRefId ?? 'mcu_1',
      sourcePinId: '3v3',
      consumers: [],
    },
    '5V': {
      rail: '5V',
      sourceRefId: wiringHubRefId ?? 'mcu_1',
      sourcePinId: wiringHubRefId === 'shield_1' ? 'ex5v' : '5v',
      consumers: [],
    },
    GND: {
      rail: 'GND',
      sourceRefId: wiringHubRefId ?? 'mcu_1',
      sourcePinId: 'gnd',
      consumers: [],
    },
  }

  const signals: PlannedSignalSpec[] = []
  const plannedConnectionList: string[] = []
  let sigIdx = 1

  // Nếu có cả ESP32 và MKE-B03 Shield → nối backbone nguồn + I2C giữa 2 bo
  if (controllerRefId && wiringHubRefId === 'shield_1') {
    signals.push(
      {
        id: `sig_${sigIdx++}`,
        kind: 'POWER_5V',
        description: 'Cấp 5V từ Vietduino ESP32 sang EX-5V của MKE-B03',
        sourceRefId: controllerRefId,
        preferredSourcePinId: '5v',
        targetRefId: 'shield_1',
        targetPinId: 'ex5v',
        requiredVoltage: '5V',
      },
      {
        id: `sig_${sigIdx++}`,
        kind: 'POWER_3V3',
        description: 'Cấp 3.3V từ Vietduino ESP32 sang 3V3 của MKE-B03',
        sourceRefId: controllerRefId,
        preferredSourcePinId: '3v3',
        targetRefId: 'shield_1',
        targetPinId: '3v3',
        requiredVoltage: '3.3V',
      },
      {
        id: `sig_${sigIdx++}`,
        kind: 'GND',
        description: 'Mass chung GND giữa Vietduino ESP32 và MKE-B03',
        sourceRefId: controllerRefId,
        preferredSourcePinId: 'gnd',
        targetRefId: 'shield_1',
        targetPinId: 'gnd',
        requiredVoltage: '0V',
      },
      {
        id: `sig_${sigIdx++}`,
        kind: 'I2C_SDA',
        description: 'Bus I2C SDA (IO21) giữa ESP32 và MKE-B03',
        sourceRefId: controllerRefId,
        preferredSourcePinId: 'sda',
        targetRefId: 'shield_1',
        targetPinId: 'sda',
        requiredVoltage: '3.3V',
      },
      {
        id: `sig_${sigIdx++}`,
        kind: 'I2C_SCL',
        description: 'Bus I2C SCL (IO22) giữa ESP32 và MKE-B03',
        sourceRefId: controllerRefId,
        preferredSourcePinId: 'scl',
        targetRefId: 'shield_1',
        targetPinId: 'scl',
        requiredVoltage: '3.3V',
      },
    )
    plannedConnectionList.push('Vietduino ESP32 ↔ MKE-B03: 5V, 3V3, GND, I2C SDA(21), SCL(22)')
  }

  const hubRef = wiringHubRefId
  const hubComp = components.find((c) => c.refId === hubRef)

  // Theo dõi cặp LED rời + điện trở hạn dòng
  const discreteLeds = components.filter((c) => c.catalogType === 'led')
  const resistors = components.filter((c) => c.catalogType === 'resistor')
  const pairedResistorIds = new Set<string>()

  if (hubRef && hubComp) {
    // Đấu nhánh nối tiếp cho LED rời + Điện trở hạn dòng (GPIO -> R.A, R.B -> LED.A(+), LED.K(-) -> GND)
    discreteLeds.forEach((ledComp, idx) => {
      const resComp = resistors[idx]
      if (resComp) {
        pairedResistorIds.add(resComp.refId)
        signals.push(
          {
            id: `sig_${sigIdx++}`,
            kind: 'GPIO_OUT',
            description: `Ngõ ra điều khiển ${ledComp.name} qua điện trở hạn dòng ${resComp.name}`,
            sourceRefId: hubRef,
            targetRefId: resComp.refId,
            targetPinId: 'p1',
            requiredVoltage: wantsArduino ? '5V' : '3.3V',
            requiresOutputCapable: true,
          },
          {
            id: `sig_${sigIdx++}`,
            kind: 'SERIES_PASSIVE',
            description: `Nối tiếp điện trở ${resComp.name} vào cực dương Anode của ${ledComp.name}`,
            sourceRefId: resComp.refId,
            preferredSourcePinId: 'p2',
            targetRefId: ledComp.refId,
            targetPinId: 'anode',
            requiredVoltage: 'PASSIVE',
          },
          {
            id: `sig_${sigIdx++}`,
            kind: 'GND',
            description: `Nối cực âm Cathode K(-) của ${ledComp.name} về GND`,
            sourceRefId: hubRef,
            preferredSourcePinId: 'gnd',
            targetRefId: ledComp.refId,
            targetPinId: 'cathode',
            requiredVoltage: '0V',
          },
        )
        powerRailsMap.GND.consumers.push({
          refId: ledComp.refId,
          pinId: 'cathode',
          pinLabel: 'K(-)',
        })
        plannedConnectionList.push(
          `${hubComp.name} [GPIO OUT] → ${resComp.name} (A–B) → ${ledComp.name} A(+) | K(-) → GND`,
        )
      }
    })

    // Các linh kiện ngoại vi chuẩn khác
    let bh1750Index = 0
    for (const comp of components) {
      if (
        comp.role === 'controller' ||
        comp.role === 'shield' ||
        comp.catalogType === 'led' ||
        pairedResistorIds.has(comp.refId) ||
        comp.catalogType === 'breadboard'
      ) {
        continue
      }

      const def = findComponentByType(catalog, comp.catalogType)
      if (!def) continue

      // Nguồn VCC & GND theo đúng PinDef catalog
      for (const pin of def.pins) {
        if (pin.role === 'VCC_3V3') {
          powerRailsMap['3.3V'].consumers.push({
            refId: comp.refId,
            pinId: pin.id,
            pinLabel: pin.label,
          })
          signals.push({
            id: `sig_${sigIdx++}`,
            kind: 'POWER_3V3',
            description: `Cấp nguồn 3.3V cho ${comp.name}.${pin.label}`,
            sourceRefId: hubRef,
            preferredSourcePinId: '3v3',
            targetRefId: comp.refId,
            targetPinId: pin.id,
            requiredVoltage: '3.3V',
          })
        } else if (pin.role === 'VCC_5V') {
          powerRailsMap['5V'].consumers.push({
            refId: comp.refId,
            pinId: pin.id,
            pinLabel: pin.label,
          })
          signals.push({
            id: `sig_${sigIdx++}`,
            kind: 'POWER_5V',
            description: `Cấp nguồn 5V cho ${comp.name}.${pin.label}`,
            sourceRefId: hubRef,
            preferredSourcePinId: hubRef === 'shield_1' ? 'ex5v' : '5v',
            targetRefId: comp.refId,
            targetPinId: pin.id,
            requiredVoltage: '5V',
          })
        } else if (pin.role === 'GND') {
          powerRailsMap.GND.consumers.push({
            refId: comp.refId,
            pinId: pin.id,
            pinLabel: pin.label,
          })
          signals.push({
            id: `sig_${sigIdx++}`,
            kind: 'GND',
            description: `Nối mass GND cho ${comp.name}.${pin.label}`,
            sourceRefId: hubRef,
            preferredSourcePinId: 'gnd',
            targetRefId: comp.refId,
            targetPinId: pin.id,
            requiredVoltage: '0V',
          })
        } else if (pin.role === 'SDA') {
          signals.push({
            id: `sig_${sigIdx++}`,
            kind: 'I2C_SDA',
            description: `Bus I2C SDA cho ${comp.name}`,
            sourceRefId: hubRef,
            preferredSourcePinId: 'sda',
            targetRefId: comp.refId,
            targetPinId: pin.id,
            requiredVoltage: '3.3V',
          })
        } else if (pin.role === 'SCL') {
          signals.push({
            id: `sig_${sigIdx++}`,
            kind: 'I2C_SCL',
            description: `Bus I2C SCL cho ${comp.name}`,
            sourceRefId: hubRef,
            preferredSourcePinId: 'scl',
            targetRefId: comp.refId,
            targetPinId: pin.id,
            requiredVoltage: '3.3V',
          })
        } else if (comp.catalogType === 'bh1750' && pin.id === 'addr') {
          bh1750Index += 1
          const tieToRail = bh1750Index === 1 ? 'GND' : '3.3V'
          signals.push({
            id: `sig_${sigIdx++}`,
            kind: 'I2C_ADDR',
            description: `Định địa chỉ I2C ${comp.name}: ADDR → ${tieToRail} (${tieToRail === 'GND' ? '0x23' : '0x5C'})`,
            sourceRefId: hubRef,
            preferredSourcePinId: tieToRail === 'GND' ? 'gnd' : '3v3',
            targetRefId: comp.refId,
            targetPinId: pin.id,
            requiredVoltage: tieToRail === 'GND' ? '0V' : '3.3V',
            tieToRail,
          })
        } else if (pin.role === 'ADC_INPUT') {
          signals.push({
            id: `sig_${sigIdx++}`,
            kind: 'ADC_INPUT',
            description: `Đọc tín hiệu Analog từ ${comp.name}.${pin.label}`,
            sourceRefId: hubRef,
            targetRefId: comp.refId,
            targetPinId: pin.id,
            requiredVoltage: wantsArduino ? '5V' : '3.3V',
          })
        } else if (pin.role === 'DIGITAL_IN') {
          signals.push({
            id: `sig_${sigIdx++}`,
            kind: 'GPIO_OUT',
            description: `Điều khiển số cho ${comp.name}.${pin.label}`,
            sourceRefId: hubRef,
            targetRefId: comp.refId,
            targetPinId: pin.id,
            requiredVoltage: wantsArduino ? '5V' : '3.3V',
            requiresOutputCapable: true,
          })
        } else if (pin.role === 'GPIO') {
          const isDht = comp.catalogType === 'dht22'
          const isButton = comp.catalogType === 'button'
          const isKeypad = comp.catalogType === 'keypad4x4'
          signals.push({
            id: `sig_${sigIdx++}`,
            kind: isButton ? 'GPIO_IN' : 'GPIO_BIDIR',
            description: `Tín hiệu ${isDht ? '1-Wire DATA' : isButton ? 'Nút nhấn' : isKeypad ? `Keypad ${pin.label}` : pin.label} cho ${comp.name}`,
            sourceRefId: hubRef,
            targetRefId: comp.refId,
            targetPinId: pin.id,
            requiredVoltage: wantsArduino ? '5V' : '3.3V',
            requiresOutputCapable: isDht || isKeypad,
            requiresPullUp: isButton || isKeypad,
          })
        }
      }

      // Ghi mô tả kết nối dễ đọc
      if (comp.interfaceKind === 'I2C') {
        const addrNote =
          comp.catalogType === 'bh1750'
            ? `, ADDR→${bh1750Index === 1 ? 'GND(0x23)' : '3V3(0x5C)'}`
            : comp.catalogType === 'mke_m09'
              ? ' (0x68)'
              : ' (0x27/0x3F)'
        plannedConnectionList.push(
          `${comp.name} ↔ ${hubComp.name}: ${comp.supplyVoltage}, GND, SDA, SCL${addrNote}`,
        )
      } else if (comp.interfaceKind === '1-WIRE') {
        plannedConnectionList.push(
          `${comp.name} ↔ ${hubComp.name}: ${comp.supplyVoltage}, GND, DATA → GPIO hai chiều (tránh IO34/35)`,
        )
      } else if (comp.interfaceKind === 'ANALOG') {
        plannedConnectionList.push(
          `${comp.name} ↔ ${hubComp.name}: ${comp.supplyVoltage}, GND, SIG → ADC1`,
        )
      } else if (comp.interfaceKind === 'DIGITAL') {
        plannedConnectionList.push(
          `${comp.name} ↔ ${hubComp.name}: ${comp.supplyVoltage !== 'PASSIVE' ? `${comp.supplyVoltage}, ` : ''}GND, S → GPIO`,
        )
      } else if (comp.interfaceKind === 'MATRIX') {
        plannedConnectionList.push(`${comp.name} ↔ ${hubComp.name}: 8 chân R1–R4, C1–C4 → GPIO pull-up`)
      }
    }
  }

  const powerRails = (Object.values(powerRailsMap) as PlannedPowerRail[]).filter(
    (rail) => rail.consumers.length > 0,
  )

  const summary =
    functionalBlocks.length > 0
      ? `Kế hoạch mạch gồm ${components.length} linh kiện: ${functionalBlocks.join(' · ')}.`
      : 'Chưa xác định được khối chức năng hợp lệ từ yêu cầu.'

  return {
    rawRequest,
    normalizedRequest: normalized,
    summary,
    functionalBlocks,
    controllerRefId,
    components,
    powerRails,
    signals,
    plannedConnectionList,
    warnings,
    unresolvedItems,
  }
}
