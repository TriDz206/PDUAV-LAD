import type { HardwareProfile, PlacedPart, SimulationState, Wire } from '../types/lab'

export interface CodeDiagnostic {
  line?: number
  severity: 'error' | 'warning' | 'info'
  message: string
}

export function generateChrysanthemumCode(
  sim: SimulationState,
  profileOverride?: HardwareProfile,
): string {
  const profile = profileOverride || sim.hardwareProfile
  const useBh1750 = profile !== 'mkes02_led'
  const z1 = sim.zones[0]
  const z2 = sim.zones[1]
  const outLabel =
    profile === 'mkes02_led'
      ? 'MKE-M01 LED'
      : profile === 'hybrid'
        ? 'MKE-M05 Relay (L1) + MKE-M01 LED (L2)'
        : 'MKE-M05 1-Relay (AC 220V)'

  return `// ============================================================================
// HE THONG CHIEU SANG TU DONG VUON HOA CUC - VIETDUINO ESP32 + MKE-B03 SHIELD
// Cau hinh: ${useBh1750 ? '2x BH1750 (I2C 0x23 / 0x5C)' : '2x MKE-S02 LDR (A0=IO35, A1=IO34)'} + ${outLabel}
// Tham chieu pinout thuc te: MKE-B03 cot ES (ESP32-S)
// ============================================================================

#include <Wire.h>
#include <RTClib.h>
#include <LiquidCrystal_I2C.h>
#include <Keypad.h>
${useBh1750 ? '#include <BH1750.h>' : ''}

// --- Bus I2C (Vietduino ESP32 / MKE-B03) ---
constexpr int I2C_SDA_PIN = 21;
constexpr int I2C_SCL_PIN = 22;

// --- Ngo ra dieu khien den (D2 = IO16, D3 = IO17 tren MKE-B03) ---
constexpr int LAMP1_PIN = 16; // Luong 1
constexpr int LAMP2_PIN = 17; // Luong 2
${
  useBh1750
    ? `BH1750 bh1(0x23); // ADDR -> GND
BH1750 bh2(0x5C); // ADDR -> 3V3`
    : `constexpr int LDR1_PIN = 35; // A0 tren MKE-B03 (Input-only)
constexpr int LDR2_PIN = 34; // A1 tren MKE-B03 (Input-only)`
}

RTC_DS1307 rtc;
LiquidCrystal_I2C lcd(0x27, 20, 4); // Doi thanh 0x3F neu LCD khong hien thi

// --- Ban phim ma tran 4x4 (tranh IO34/IO35, IO2, IO5) ---
const byte ROWS = 4;
const byte COLS = 4;
char keys[ROWS][COLS] = {
  {'1','2','3','A'},
  {'4','5','6','B'},
  {'7','8','9','C'},
  {'*','0','#','D'}
};
byte rowPins[ROWS] = {25, 26, 27, 14}; // D4, D5, D6, D7
byte colPins[COLS] = {13, 23, 19, 18}; // D9, D11, D12, D13
Keypad keypad = Keypad(makeKeymap(keys), rowPins, colPins, ROWS, COLS);

// --- Tham so lich chieu sang vuon hoa cuc ---
bool autoMode = ${sim.mode === 'AUTO' ? 'true' : 'false'};
bool manualLamp1 = false;
bool manualLamp2 = false;

int z1StartH = ${z1.startHour}, z1StartM = ${z1.startMin}, z1EndH = ${z1.endHour}, z1EndM = ${z1.endMin};
int z2StartH = ${z2.startHour}, z2StartM = ${z2.startMin}, z2EndH = ${z2.endHour}, z2EndM = ${z2.endMin};
${useBh1750 ? `float luxThreshold = ${z1.luxThreshold.toFixed(1)};` : `int adcThreshold = ${z1.adcThreshold};`}

int toMinutes(int h, int m) { return h * 60 + m; }

bool isWithinSchedule(int nowMin, int startMin, int endMin) {
  if (startMin == endMin) return false;
  if (startMin < endMin) return nowMin >= startMin && nowMin < endMin;
  return nowMin >= startMin || nowMin < endMin; // Ho tro qua nua dem
}

${
  !useBh1750
    ? `int readAveragedAdc(int pin, int samples = 8) {
  long sum = 0;
  for (int i = 0; i < samples; i++) {
    sum += analogRead(pin);
    delay(2);
  }
  return sum / samples;
}
`
    : ''
}void setup() {
  Serial.begin(115200);
  pinMode(LAMP1_PIN, OUTPUT);
  pinMode(LAMP2_PIN, OUTPUT);
  digitalWrite(LAMP1_PIN, LOW);
  digitalWrite(LAMP2_PIN, LOW);

  Wire.begin(I2C_SDA_PIN, I2C_SCL_PIN);

  lcd.init();
  lcd.backlight();
  lcd.setCursor(0, 0);
  lcd.print("VUON HOA CUC ESP32");

  if (!rtc.begin(&Wire)) {
    Serial.println("LOI: Khong tim thay RTC MKE-M09!");
  } else if (!rtc.isrunning()) {
    rtc.adjust(DateTime(F(__DATE__), F(__TIME__)));
  }

${
  useBh1750
    ? `  bh1.begin(BH1750::CONTINUOUS_HIGH_RES_MODE, 0x23, &Wire);
  bh2.begin(BH1750::CONTINUOUS_HIGH_RES_MODE, 0x5C, &Wire);`
    : `  // IO34, IO35 la Input-only, khong can pinMode`
}
}

void loop() {
  char k = keypad.getKey();
  if (k == 'A') autoMode = !autoMode;
  if (k == 'B') { autoMode = false; manualLamp1 = !manualLamp1; }
  if (k == 'C') { autoMode = false; manualLamp2 = !manualLamp2; }

  DateTime now = rtc.now();
  int nowMin = toMinutes(now.hour(), now.minute());

${
  useBh1750
    ? `  float val1 = bh1.readLightLevel();
  float val2 = bh2.readLightLevel();
  bool dark1 = (val1 >= 0 && val1 < luxThreshold);
  bool dark2 = (val2 >= 0 && val2 < luxThreshold);`
    : `  int val1 = readAveragedAdc(LDR1_PIN);
  int val2 = readAveragedAdc(LDR2_PIN);
  bool dark1 = (val1 < adcThreshold);
  bool dark2 = (val2 < adcThreshold);`
}

  bool in1 = isWithinSchedule(nowMin, toMinutes(z1StartH, z1StartM), toMinutes(z1EndH, z1EndM));
  bool in2 = isWithinSchedule(nowMin, toMinutes(z2StartH, z2StartM), toMinutes(z2EndH, z2EndM));

  bool out1 = autoMode ? (in1 && dark1) : manualLamp1;
  bool out2 = autoMode ? (in2 && dark2) : manualLamp2;

  digitalWrite(LAMP1_PIN, out1 ? HIGH : LOW);
  digitalWrite(LAMP2_PIN, out2 ? HIGH : LOW);

  static unsigned long lastUi = 0;
  if (millis() - lastUi >= 500) {
    lastUi = millis();
    char line0[21], line1[21], line2[21];
    snprintf(line0, 21, "%02d/%02d %02d:%02d:%02d [%s]",
             now.day(), now.month(), now.hour(), now.minute(), now.second(),
             autoMode ? "AUTO" : "TAY ");
    ${
      useBh1750
        ? `snprintf(line1, 21, "LUX1:%.0f LUX2:%.0f", val1, val2);`
        : `snprintf(line1, 21, "ADC1:%4d ADC2:%4d", val1, val2);`
    }
    snprintf(line2, 21, "D1:%s D2:%s", out1 ? "BAT" : "TAT", out2 ? "BAT" : "TAT");
    lcd.setCursor(0, 0); lcd.print(line0);
    lcd.setCursor(0, 1); lcd.print(line1);
    lcd.setCursor(0, 2); lcd.print(line2);
    lcd.setCursor(0, 3); lcd.print("A:Mode B:D1 C:D2    ");
  }
}
`
}

function findConnectedEsp32GpioForPart(
  parts: PlacedPart[],
  wires: Wire[],
  targetPartId: number,
  targetPinId?: string,
): number | null {
  const pinIdToGpio: Record<string, number> = {
    io16: 16,
    d2: 16,
    io17: 17,
    d3: 17,
    io13: 13,
    io18: 18,
    io19: 19,
    io23: 23,
    io33: 33,
    io34: 34,
    a1: 34,
    io35: 35,
    a0: 35,
    d4: 25,
    d5: 26,
  }
  const mcuIds = new Set(
    parts.filter((p) => p.type === 'vietduino_esp32' || p.type === 'mke_b03').map((p) => p.id),
  )

  const checkDirect = (partId: number, pinId?: string): number | null => {
    for (const w of wires) {
      const aMatch = w.a.partId === partId && (!pinId || w.a.pinId === pinId)
      const bMatch = w.b.partId === partId && (!pinId || w.b.pinId === pinId)
      if (aMatch && w.b.partId !== undefined && mcuIds.has(w.b.partId) && w.b.pinId) {
        const gpio = pinIdToGpio[w.b.pinId]
        if (gpio !== undefined) return gpio
      }
      if (bMatch && w.a.partId !== undefined && mcuIds.has(w.a.partId) && w.a.pinId) {
        const gpio = pinIdToGpio[w.a.pinId]
        if (gpio !== undefined) return gpio
      }
    }
    return null
  }

  const direct = checkDirect(targetPartId, targetPinId)
  if (direct !== null) return direct

  // Nếu LED đi qua điện trở nối tiếp, lần ngược qua điện trở về chân GPIO
  for (const w of wires) {
    const aMatch = w.a.partId === targetPartId && (!targetPinId || w.a.pinId === targetPinId)
    const bMatch = w.b.partId === targetPartId && (!targetPinId || w.b.pinId === targetPinId)
    const peerPartId = aMatch ? w.b.partId : bMatch ? w.a.partId : undefined
    if (peerPartId !== undefined) {
      const peer = parts.find((p) => p.id === peerPartId)
      if (peer?.type === 'resistor') {
        const viaRes = checkDirect(peer.id)
        if (viaRes !== null) return viaRes
      }
    }
  }
  return null
}

export function generateCodeFromCircuit(
  parts: PlacedPart[],
  wires: Wire[],
  sim: SimulationState,
): string {
  const hasBh1750 = parts.some((p) => p.type === 'bh1750')
  const hasMkeS02 = parts.some((p) => p.type === 'mke_s02')
  const hasRelay = parts.some((p) => p.type === 'mke_m05')
  const hasMkeLed = parts.some((p) => p.type === 'mke_m01')
  const hasDiscreteLed = parts.some((p) => p.type === 'led')
  const hasLcd = parts.some((p) => p.type === 'lcd2004_i2c')
  const hasRtc = parts.some((p) => p.type === 'mke_m09')
  const hasKeypad = parts.some((p) => p.type === 'keypad4x4')
  const dhtPart = parts.find((p) => p.type === 'dht22')

  const headerComment = `// Sinh tu so do mach hien tai: ${parts.length} linh kien, ${wires.length} day noi\n`

  // Nếu là mạch tổng thể Vườn Hoa Cúc (có RTC/Keypad/Relay/LDR) → giữ nguyên code đầy đủ
  if (hasRtc || hasKeypad || hasRelay || hasMkeS02 || hasMkeLed) {
    let derivedProfile: HardwareProfile = sim.hardwareProfile
    if (hasBh1750 && !hasMkeS02) derivedProfile = hasRelay && (hasMkeLed || hasDiscreteLed) ? 'hybrid' : 'bh1750_relay'
    else if (hasMkeS02 && !hasBh1750) derivedProfile = 'mkes02_led'
    return headerComment + generateChrysanthemumCode(sim, derivedProfile)
  }

  // Sinh code chính xác theo các mạch độc lập từ Circuit Planner / Auto-Wiring
  if (dhtPart || hasBh1750 || hasLcd || hasDiscreteLed) {
    const dhtPin = dhtPart ? (findConnectedEsp32GpioForPart(parts, wires, dhtPart.id, 'data') ?? 16) : null
    const ledPart = parts.find((p) => p.type === 'led')
    const ledPin = ledPart ? (findConnectedEsp32GpioForPart(parts, wires, ledPart.id, 'anode') ?? 16) : null
    const usesI2c = hasBh1750 || hasLcd

    return `${headerComment}// Vietduino ESP32 (ESP-WROOM-32E) · Pinout dong bo tu so do dau day
${usesI2c ? '#include <Wire.h>\n' : ''}${hasBh1750 ? '#include <BH1750.h>\n' : ''}${hasLcd ? '#include <LiquidCrystal_I2C.h>\n' : ''}${dhtPart ? '#include <DHT.h>\n' : ''}
${usesI2c ? 'constexpr int I2C_SDA_PIN = 21;\nconstexpr int I2C_SCL_PIN = 22;\n' : ''}${hasBh1750 ? 'BH1750 lightMeter(0x23);\n' : ''}${hasLcd ? 'LiquidCrystal_I2C lcd(0x27, 20, 4);\n' : ''}${dhtPart && dhtPin !== null ? `constexpr int DHT_PIN = ${dhtPin};\nDHT dht(DHT_PIN, DHT22);\n` : ''}${ledPart && ledPin !== null ? `constexpr int LED_PIN = ${ledPin};\n` : ''}
void setup() {
  Serial.begin(115200);
${usesI2c ? '  Wire.begin(I2C_SDA_PIN, I2C_SCL_PIN);\n' : ''}${hasBh1750 ? '  lightMeter.begin(BH1750::CONTINUOUS_HIGH_RES_MODE, 0x23, &Wire);\n' : ''}${hasLcd ? '  lcd.init();\n  lcd.backlight();\n  lcd.setCursor(0, 0);\n  lcd.print("PDUAV-LAB ESP32");\n' : ''}${dhtPart ? '  dht.begin();\n' : ''}${ledPart && ledPin !== null ? '  pinMode(LED_PIN, OUTPUT);\n  digitalWrite(LED_PIN, LOW);\n' : ''}}

void loop() {
${hasBh1750 ? '  float lux = lightMeter.readLightLevel();\n  Serial.printf("BH1750 Lux: %.1f lx\\n", lux);\n' : ''}${dhtPart ? '  float h = dht.readHumidity();\n  float t = dht.readTemperature();\n  if (!isnan(h) && !isnan(t)) {\n    Serial.printf("DHT22 T=%.1f C | H=%.1f %%\\n", t, h);\n  }\n' : ''}${hasLcd ? `  lcd.setCursor(0, 1);\n  lcd.print(${hasBh1750 ? '"LUX: " + String(lux, 1) + " lx   "' : dhtPart ? '"T:" + String(t, 1) + "C H:" + String(h, 0) + "%  "' : '"I2C LCD READY       "'});\n` : ''}${ledPart && ledPin !== null ? '  digitalWrite(LED_PIN, HIGH);\n  delay(500);\n  digitalWrite(LED_PIN, LOW);\n  delay(500);\n' : '  delay(1000);\n'}}
`
  }

  return headerComment + generateChrysanthemumCode(sim, sim.hardwareProfile)
}

export function generatePresetTestSketch(preset: 'rtc' | 'bh1750' | 'mkes02'): string {
  if (preset === 'rtc') {
    return `#include <Wire.h>
#include <RTClib.h>

RTC_DS1307 rtc;

void setup() {
  Serial.begin(115200);
  Wire.begin(21, 22); // SDA=IO21, SCL=IO22 tren Vietduino ESP32
  if (!rtc.begin(&Wire)) {
    Serial.println("Khong tim thay MKE-M09 RTC DS1307!");
    while (1) delay(100);
  }
  if (!rtc.isrunning()) {
    rtc.adjust(DateTime(F(__DATE__), F(__TIME__)));
  }
}

void loop() {
  DateTime now = rtc.now();
  Serial.printf("%02d/%02d/%04d %02d:%02d:%02d\\n",
                now.day(), now.month(), now.year(),
                now.hour(), now.minute(), now.second());
  delay(1000);
}
`
  }

  if (preset === 'bh1750') {
    return `#include <Wire.h>
#include <BH1750.h>

BH1750 bh1(0x23); // ADDR -> GND
BH1750 bh2(0x5C); // ADDR -> 3V3

void setup() {
  Serial.begin(115200);
  Wire.begin(21, 22);
  Serial.printf("BH1750 #1 (0x23): %s\\n", bh1.begin(BH1750::CONTINUOUS_HIGH_RES_MODE, 0x23, &Wire) ? "OK" : "LOI");
  Serial.printf("BH1750 #2 (0x5C): %s\\n", bh2.begin(BH1750::CONTINUOUS_HIGH_RES_MODE, 0x5C, &Wire) ? "OK" : "LOI");
}

void loop() {
  Serial.printf("Lux1: %.1f lx | Lux2: %.1f lx\\n", bh1.readLightLevel(), bh2.readLightLevel());
  delay(1000);
}
`
  }

  return `// Test 2 cam bien MKE-S02 LDR (A0=IO35, A1=IO34) + 2 LED MKE-M01 (D2=IO16, D3=IO17)
constexpr int LDR1 = 35;
constexpr int LDR2 = 34;
constexpr int LED1 = 16;
constexpr int LED2 = 17;

void setup() {
  Serial.begin(115200);
  pinMode(LED1, OUTPUT);
  pinMode(LED2, OUTPUT);
}

void loop() {
  int a1 = analogRead(LDR1);
  int a2 = analogRead(LDR2);
  digitalWrite(LED1, a1 < 1500 ? HIGH : LOW);
  digitalWrite(LED2, a2 < 1500 ? HIGH : LOW);
  Serial.printf("IO35=%4d | IO34=%4d\\n", a1, a2);
  delay(400);
}
`
}

export function validateEsp32Code(code: string): CodeDiagnostic[] {
  const diags: CodeDiagnostic[] = []
  const lines = code.split('\n')

  if (!/void\s+setup\s*\(/.test(code)) {
    diags.push({ severity: 'error', message: 'Thiếu hàm bắt buộc void setup().' })
  }
  if (!/void\s+loop\s*\(/.test(code)) {
    diags.push({ severity: 'error', message: 'Thiếu hàm bắt buộc void loop().' })
  }

  // Brace balance
  let braces = 0
  let parens = 0
  lines.forEach((line, idx) => {
    const clean = line.replace(/\/\/.*$/, '')
    for (const ch of clean) {
      if (ch === '{') braces++
      if (ch === '}') braces--
      if (ch === '(') parens++
      if (ch === ')') parens--
    }
    if (/pinMode\s*\(\s*(34|35|36|39)\s*,\s*OUTPUT\s*\)/.test(clean)) {
      diags.push({
        line: idx + 1,
        severity: 'error',
        message: 'Chân GPIO 34/35/36/39 trên ESP32 là Input-only, không được cấu hình OUTPUT.',
      })
    }
    if (/pinMode\s*\(\s*(6|7|8|9|10|11)\s*,/.test(clean)) {
      diags.push({
        line: idx + 1,
        severity: 'error',
        message: 'GPIO 6–11 nối với Flash nội bộ ESP32, dùng sẽ làm treo mạch.',
      })
    }
    if (/pinMode\s*\(\s*(34|35)\s*,\s*INPUT_PULLUP\s*\)/.test(clean)) {
      diags.push({
        line: idx + 1,
        severity: 'warning',
        message: 'GPIO 34/35 không có điện trở pull-up nội; cần gắn trở ngoài.',
      })
    }
  })

  if (braces !== 0) {
    diags.push({ severity: 'error', message: `Dấu ngoặc nhọn { } chưa cân bằng (lệch ${braces}).` })
  }
  if (parens !== 0) {
    diags.push({ severity: 'error', message: `Dấu ngoặc đơn ( ) chưa cân bằng (lệch ${parens}).` })
  }

  if (/Wire\.h|RTC_DS1307|BH1750|LiquidCrystal_I2C/.test(code) && !/Wire\.begin/.test(code)) {
    diags.push({
      severity: 'warning',
      message: 'Có dùng thiết bị I2C nhưng chưa gọi Wire.begin(21, 22).',
    })
  }

  if (diags.length === 0) {
    diags.push({
      severity: 'info',
      message: 'Kiểm tra tĩnh hoàn tất: 0 lỗi cú pháp cơ bản & tương thích pinout Vietduino ESP32.',
    })
  }
  return diags
}
