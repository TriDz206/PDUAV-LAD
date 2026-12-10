export type WorkspaceTab =
  | 'dashboard'
  | 'iot'
  | 'simulation'
  | 'twin'
  | 'library'
  | 'view3d'
  | 'circuit'
  | 'code'
  | 'charts'
  | 'calculator'
  | 'assistant'
  | 'ai_office'
  | 'reports'

export type ThemeMode = 'dark' | 'light'

export type HardwareProfile = 'bh1750_relay' | 'mkes02_led' | 'hybrid'

export type WeatherType = 'sunny' | 'cloudy' | 'rainy'

export type ControlMode = 'AUTO' | 'MANUAL'

export type PinRole =
  | 'VCC_5V'
  | 'VCC_3V3'
  | 'GND'
  | 'SDA'
  | 'SCL'
  | 'GPIO'
  | 'ADC_INPUT'
  | 'DIGITAL_OUT'
  | 'DIGITAL_IN'
  | 'AC_COM'
  | 'AC_NO'
  | 'AC_NC'
  | 'PASSIVE'

export interface PinDef {
  id: string
  label: string
  gpio?: number
  role: PinRole
  voltage: '3.3V' | '5V' | '3.3V/5V' | '0V' | '220VAC' | 'PASSIVE'
  direction: 'IN' | 'OUT' | 'BIDIR' | 'PWR' | 'PASSIVE'
  required?: boolean
  notes?: string
  /** Relative normalized position (0..1) on the component node in Circuit View */
  rx: number
  ry: number
}

export interface HardwareImages {
  front?: string
  back?: string
  angle?: string
  renderBoth?: string
  renderAngle?: string
  assembly?: string
  pinout?: string
  sourceDirNote: string
  cadStatus: 'REFERENCE-BASED MODEL / NOT VERIFIED CAD' | 'VERIFIED CAD'
  missingNotes?: string[]
}

export interface HardwareComponent {
  id: string
  type: string
  model: string
  name: string
  manufacturer: string
  category:
    | 'Vi điều khiển'
    | 'Mạch mở rộng'
    | 'Cảm biến'
    | 'Hiển thị & Nhập liệu'
    | 'Đóng cắt & Chiếu sáng'
    | 'Bảng mạch'
    | 'Cơ bản'
    | 'Nguồn'
    | 'Điều khiển'
  isRealProjectPart: boolean
  summary: string
  voltage: string
  current: string
  interfaceType: string
  specs: string[]
  pinoutTable: Array<{
    pin: string
    functionName: string
    esp32Gpio?: string
    voltage: string
    note: string
  }>
  libraries: string[]
  usageGuide: string[]
  datasheetNotes: string
  images: HardwareImages
  pins: PinDef[]
  /** Footprint dimensions in Circuit Canvas (px) */
  width: number
  height: number
  isCustom?: boolean
}

/**
 * Transform 3D của một linh kiện đã đặt.
 *
 * - `x`, `y`, `z`: vị trí gốc (origin) của model trong world space.
 * - `rotationX`, `rotationY`, `rotationZ`: góc xoay theo độ (degree).
 *
 * Các trường này là optional để tương thích với project cũ chỉ có dữ liệu 2D.
 * Khi thiếu, `threeSceneMath.resolvePart3DTransform()` sẽ suy ra vị trí 3D
 * tạm thời từ `x`/`y`/`rotation` của layout 2D.
 */
export interface Part3DTransform {
  x: number
  y: number
  z: number
  rotationX?: number
  rotationY?: number
  rotationZ?: number
}

export interface PlacedPart {
  id: number
  type: string
  name: string
  model?: string
  x: number
  y: number
  rotation?: number
  pins: number
  /** Layout 3D riêng của linh kiện (optional, backward-compatible). */
  pos3d?: Part3DTransform
}

export interface WireEndpoint {
  x: number
  y: number
  partId?: number
  /** Chân linh kiện trong catalog (part type khác breadboard). */
  pinId?: string
  pinLabel?: string
  /**
   * Lỗ breadboard có danh tính ổn định, ví dụ `hole:col:1:row:1` hoặc
   * `hole:rail:top-pos:4`. Tùy chọn để project cũ vẫn mở được.
   */
  holeId?: string
}

/**
 * Điểm bẻ hướng của dây trên sơ đồ 2D. Tọa độ tuyệt đối trong canvas.
 * Không bắt buộc: dây cũ chỉ có a/b vẫn được định tuyến vuông góc tự động.
 */
export interface WireBend {
  x: number
  y: number
}

/** Kiểu hiển thị của dây trong Builder 3D. Giá trị cũ không khai báo vẫn dùng curve3d. */
export type WireDisplayStyle = 'curve3d' | 'orthogonal3d' | 'flat3d'

/** Trạng thái kết nối logic; chỉ dùng để ghi chú, không thay thế ERC. */
export type WireConnectionStatus = 'connected'

export interface Wire {
  id: number
  color?: string
  a: WireEndpoint
  b: WireEndpoint
  /** Các điểm bẻ hướng tùy chọn; vắng mặt = định tuyến tự động. */
  bends?: WireBend[]
  /** Bổ sung cho Builder 3D, có giá trị mặc định khi đọc project cũ. */
  style?: WireDisplayStyle
  /** Chiều cao vòm dây 3D tùy chỉnh (unit). */
  archHeight?: number
  status?: WireConnectionStatus
}

export type ErcSeverity = 'error' | 'warning' | 'info'

/** Mã quy tắc ERC cố định, dùng cho bộ lọc và báo cáo. */
export type ErcRuleId =
  | 'ERC-001'
  | 'ERC-002'
  | 'ERC-003'
  | 'ERC-004'
  | 'ERC-005'
  | 'ERC-006'
  | 'ERC-007'
  | 'ERC-008'
  | 'ERC-009'
  | 'ERC-010'
  | 'ERC-011'

/**
 * Một kết quả ERC độc lập với UI.
 *
 * `detail` được giữ lại làm mô tả ngắn để tương thích với các màn hình cũ
 * (Báo cáo / AI / thanh trạng thái). Các trường còn lại bổ sung ngữ cảnh
 * linh kiện, chân, dây và hướng khắc phục cho bảng ERC mới.
 */
export interface ErcIssue {
  id: string
  ruleId: ErcRuleId
  severity: ErcSeverity
  /** Mã tương thích cũ; với ERC Phase 4 bằng `ruleId`. */
  code: string
  title: string
  /** Mô tả ngắn gọn hiển thị trong danh sách. */
  detail: string
  /** Nguyên nhân kỹ thuật / topology dẫn tới kết quả. */
  cause: string
  /** Các bước kiểm tra đề xuất, chỉ dựa trên dữ liệu hiện có. */
  suggestedChecks: string[]
  partId?: number
  partName?: string
  pinId?: string
  pinLabel?: string
  wireId?: number
  relatedWireId?: number
  relatedPartId?: number
  relatedPartName?: string
  /** true khi hạng mục đã được kiểm tra và không còn vi phạm. */
  resolved: boolean
  /** true khi catalog/thiết kế không đủ dữ liệu để kết luận. */
  undetermined?: boolean
}

export interface ScheduleZone {
  id: 1 | 2
  name: string
  startHour: number
  startMin: number
  endHour: number
  endMin: number
  luxThreshold: number
  adcThreshold: number
}

export interface LampUnit {
  id: number
  zone: 1 | 2
  label: string
  gpio: number
  manualOn: boolean
  isOn: boolean
  powerWatts: number
}

export interface SimulationState {
  running: boolean
  simTag: 'SIMULATION' | 'LIVE HARDWARE'
  speedMultiplier: number
  /** Simulated RTC date/time in minutes/seconds */
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  uptimeSeconds: number
  weather: WeatherType
  autoAmbientFromClock: boolean
  manualAmbientLux: number
  ambientLux: number
  /** Per-sensor lux/adc (simulated) */
  sensor1Lux: number
  sensor2Lux: number
  sensor1Adc: number
  sensor2Adc: number
  mode: ControlMode
  hardwareProfile: HardwareProfile
  lampCount: number
  lamps: LampUnit[]
  zones: [ScheduleZone, ScheduleZone]
  /** Power & energy (SIMULATION) */
  busVoltageV: number
  acVoltageV: number
  loadCurrentA: number
  loadPowerW: number
  energyWh: number
  solarIrradianceWm2: number
  solarPowerW: number
  batterySocPct: number
  batteryVoltageV: number
  batteryState: 'CHARGING' | 'DISCHARGING' | 'FLOAT'
  /** Interactive LCD2004 & Keypad state */
  lcdPage: 0 | 1 | 2 | 3
  lastKeyPressed: string
  keypadBuffer: string
  editTarget: 'NONE' | 'Z1_START' | 'Z1_END' | 'Z2_START' | 'Z2_END' | 'LUX_TH'
  rtcBackupOk: boolean
  esp32Status:
    | 'ONLINE [SIM]'
    | 'PAUSED [SIM]'
    | 'ERROR [SIM]'
    | 'ONLINE [LIVE WI-FI]'
    | 'RECONNECTING [WI-FI]'
}

export interface TelemetryPoint {
  tLabel: string
  timestampSec: number
  lux1: number
  lux2: number
  adc1: number
  adc2: number
  lamp1On: number
  lamp2On: number
  voltageV: number
  currentA: number
  powerW: number
  energyWh: number
  batterySocPct: number
  solarPowerW: number
}

export interface ProjectBundle {
  version: string
  projectName: string
  savedAt: string
  hardwareProfile: HardwareProfile
  parts: PlacedPart[]
  wires: Wire[]
  code: string
  zones: [ScheduleZone, ScheduleZone]
  lampCount: number
  customComponents: HardwareComponent[]
}
