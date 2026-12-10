/*
 * ============================================================================
 * DỰ ÁN: HỆ THỐNG ĐIỀU KHIỂN CHIẾU SÁNG & GIÁM SÁT ÁNH SÁNG ESP32 IoT (PDUAV-LAB)
 * ============================================================================
 * 1. PHẦN CỨNG SỬ DỤNG:
 *    - Vi điều khiển : ESP32 DevKit / Vietduino ESP32 (logic 3.3V, Wi-Fi 2.4GHz)
 *    - Module Relay  : 5V (6 chân), điều khiển tại GPIO18, đóng/ngắt đồng bộ 2 LED 5V qua COM/NO
 *    - Bus I2C chung : GPIO21 (SDA), GPIO22 (SCL) — nối chung 4 thiết bị khác địa chỉ:
 *        + LCD2004 + I2C     : địa chỉ 0x27 (nguồn 5V)
 *        + RTC DS1307/DS3231 : địa chỉ 0x68 (nguồn 5V, pin cúc áo CR2032 giữ giờ)
 *        + BH1750 #1 (Lux)   : địa chỉ 0x23 (nguồn 3.3V, chân ADD nối GND)
 *        + BH1750 #2 (Lux)   : địa chỉ 0x5C (nguồn 3.3V, chân ADD nối 3.3V)
 *    - Bàn phím 4x4  : 8 chân quét ma trận 3.3V:
 *        + 4 Hàng (R1..R4)   : GPIO13, GPIO14, GPIO27, GPIO26
 *        + 4 Cột  (C1..C4)   : GPIO25, GPIO33, GPIO32, GPIO23
 *        + Phím chức năng    : [1] MANUAL BẬT | [0] MANUAL TẮT | [2] AUTO chu kỳ | [*] Hẹn giờ RTC | [3] RESET mặc định
 *    - Không sử dụng tấm pin mặt trời trong hệ thống hiện tại.
 *
 * 2. THƯ VIỆN CẦN CÀI TRONG ARDUINO IDE (Tools -> Manage Libraries):
 *    1) LiquidCrystal I2C (Frank de Brabander) — điều khiển màn hình LCD2004 qua I2C
 *    2) BH1750 (Christopher Laws)              — đọc cường độ sáng Lux từ 2 cảm biến BH1750
 *    3) RTClib (Adafruit)                      — đọc/cài đặt thời gian thực từ RTC 0x68
 *    4) Keypad (Mark Stanley, Alexander Brevig)— quét bàn phím ma trận 4x4 chống dội phím
 *    5) PubSubClient (Nick O'Leary)            — giao tiếp MQTT điều khiển từ xa qua Internet
 *    (WiFi.h, WebServer.h, Preferences.h, Wire.h đã tích hợp sẵn trong ESP32 Arduino Core)
 * ============================================================================
 */

#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <Preferences.h>
#include <PubSubClient.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <BH1750.h>
#include <RTClib.h>
#include <Keypad.h>

// ================= PHẦN 1: CẤU HÌNH WI-FI & MQTT TỪ XA =================
// Nếu có file wifi_config.h nằm cùng thư mục (được .gitignore ẩn khỏi Git để bảo mật mật khẩu),
// trình biên dịch tự động nạp thông số Wi-Fi/MQTT từ file đó; nếu không sẽ dùng giá trị mặc định bên dưới.
#if __has_include("wifi_config.h")
  #include "wifi_config.h"
#else
  #define WIFI_SSID        "TEN_WIFI_2_4GHZ_CO_INTERNET" // Wi-Fi 2.4GHz có Internet (ESP32 không bắt được 5GHz)
  #define WIFI_PASSWORD    "MAT_KHAU_WIFI"
  #define AP_SSID          "PDUAV-ESP32"                 // Tên Wi-Fi dự phòng do ESP32 tự phát nếu không vào được router
  #define AP_PASSWORD      "pdupdupdu"
  #define MQTT_BROKER_HOST "broker.emqx.io"              // Máy chủ MQTT trung gian miễn phí
  #define MQTT_BROKER_PORT 1883                          // Cổng MQTT TCP chuẩn
  #define MQTT_DEVICE_ID   "pduav-esp32-01"              // Mã định danh duy nhất cho thiết bị (khớp với web PDUAV-LAB)
  #define MQTT_PIN         ""                            // Mã PIN bảo vệ lệnh từ xa (để trống = không yêu cầu PIN)
  #define MQTT_USER        ""                            // Tài khoản Broker (nếu dùng Broker riêng)
  #define MQTT_PASS        ""
#endif

// ================= PHẦN 2: GÁN CHÂN PHẦN CỨNG & ĐỊA CHỈ I2C =================
constexpr uint8_t RELAY_PIN     = 18;   // Chân điều khiển chân S của Module Relay 5V
constexpr uint8_t I2C_SDA_PIN   = 21;   // Đường dữ liệu I2C dùng chung cho LCD, RTC, 2x BH1750
constexpr uint8_t I2C_SCL_PIN   = 22;   // Đường xung nhịp I2C dùng chung

constexpr uint8_t LCD_ADDR      = 0x27; // Địa chỉ I2C của mạch chuyển PCF8574 trên LCD2004
constexpr uint8_t BH1750_1_ADDR = 0x23; // Cảm biến BH1750 #1 (chân ADD nối GND)
constexpr uint8_t BH1750_2_ADDR = 0x5C; // Cảm biến BH1750 #2 (chân ADD nối 3.3V)

// Cấu hình mức logic kích Relay:
//   false = Active-HIGH (GPIO18 xuất HIGH 3.3V thì Relay đóng)
//   true  = Active-LOW  (GPIO18 xuất LOW 0V thì Relay đóng)
constexpr bool RELAY_ACTIVE_LOW = false;

// ================= PHẦN 2B: CẤU HÌNH BÀN PHÍM MA TRẬN 4x4 =================
constexpr byte KP_ROWS = 4;
constexpr byte KP_COLS = 4;

// Bản đồ ký tự 16 phím trên bàn phím màng/cứng 4x4
char kpKeymap[KP_ROWS][KP_COLS] = {
  {'1', '2', '3', 'A'},
  {'4', '5', '6', 'B'},
  {'7', '8', '9', 'C'},
  {'*', '0', '#', 'D'}
};

// 8 chân GPIO không trùng với Relay (18) và I2C (21, 22), đều hỗ trợ kéo lên nội 3.3V
byte kpRowPins[KP_ROWS] = {13, 14, 27, 26}; // Hàng R1..R4
byte kpColPins[KP_COLS] = {25, 33, 32, 23}; // Cột  C1..C4
Keypad keypad = Keypad(makeKeymap(kpKeymap), kpRowPins, kpColPins, KP_ROWS, KP_COLS);

// ================= PHẦN 3: KHỞI TẠO ĐỐI TƯỢNG & BIẾN TRẠNG THÁI =================
WebServer server(80);                // Máy chủ HTTP cục bộ cổng 80 (phục vụ web LAN & API cho PDUAV-LAB)
WiFiClient wifiNetClient;            // Socket TCP nền dùng cho giao thức MQTT
PubSubClient mqttClient(wifiNetClient); // Máy khách MQTT gửi dữ liệu & nhận lệnh từ xa qua Internet
Preferences prefs;                   // Bộ nhớ Flash NVS lưu bền vững cấu hình khi mất điện
LiquidCrystal_I2C lcd(LCD_ADDR, 20, 4);
BH1750 lightSensor1(BH1750_1_ADDR);
BH1750 lightSensor2(BH1750_2_ADDR);
RTC_DS1307 rtc;                      // Đọc/ghi chuẩn thanh ghi thời gian 0x68 (chạy được cho cả DS1307 & DS3231)

// 4 kênh (Topic) MQTT riêng của thiết bị dựa theo MQTT_DEVICE_ID:
String mqttTopicStatus = String("pduav/") + MQTT_DEVICE_ID + "/status"; // ESP32 gửi JSON trạng thái lên web
String mqttTopicCmd    = String("pduav/") + MQTT_DEVICE_ID + "/cmd";    // Web gửi lệnh điều khiển xuống ESP32
String mqttTopicRtc    = String("pduav/") + MQTT_DEVICE_ID + "/rtc";    // Web gửi lệnh đồng bộ giờ RTC xuống ESP32
String mqttTopicLwt    = String("pduav/") + MQTT_DEVICE_ID + "/lwt";    // Thông báo Online/Offline tự động (Last Will)

// 3 chế độ điều khiển chính của hệ thống:
enum ControlMode : uint8_t {
  MODE_MANUAL   = 0, // Bật/tắt thủ công qua phím [1]/[0] hoặc nút trên Web/MQTT
  MODE_CYCLE    = 1, // Bật/tắt luân phiên theo chu kỳ giây (mặc định 3s bật / 3s tắt)
  MODE_SCHEDULE = 2  // Hẹn giờ theo đồng hồ RTC (có thể kết hợp thêm ngưỡng ánh sáng Lux)
};

// Các biến trạng thái vận hành (được lưu vào Flash NVS mỗi khi thay đổi)
ControlMode currentMode = MODE_CYCLE;
bool relayState         = false;     // Trạng thái thực tế hiện tại của Relay (true = đang đóng/LED sáng)
bool manualRelayTarget  = false;     // Trạng thái mong muốn khi ở chế độ MANUAL

uint32_t cycleOnSec     = 3;         // Thời gian BẬT trong chế độ CYCLE (giây)
uint32_t cycleOffSec    = 3;         // Thời gian TẮT trong chế độ CYCLE (giây)
uint8_t schedStartHour  = 18;        // Giờ bắt đầu bật đèn ở chế độ SCHEDULE (18:00)
uint8_t schedStartMin   = 0;
uint8_t schedEndHour    = 6;         // Giờ tắt đèn ở chế độ SCHEDULE (06:00 — hỗ trợ qua đêm)
uint8_t schedEndMin     = 0;
float schedLuxThreshold = 50.0f;     // Ngưỡng cường độ sáng (Lux): nhỏ hơn ngưỡng này mới bật đèn
bool schedUseLux        = false;     // true = kết hợp điều kiện Lux với khung giờ; false = chỉ theo giờ RTC

// Cờ theo dõi sức khỏe phần cứng & bộ đệm giá trị đọc gần nhất
bool bh1Ready           = false;
bool bh2Ready           = false;
bool rtcReady           = false;
bool apModeActive       = false;     // true nếu ESP32 đang tự phát Wi-Fi AP dự phòng (192.168.4.1)
char lastKeyPressed     = '-';       // Phím gần nhất người dùng bấm trên bàn phím 4x4
float cachedLux1        = -1.0f;     // Giá trị Lux gần nhất của BH1750 #1 (-1 = lỗi/chưa đọc)
float cachedLux2        = -1.0f;     // Giá trị Lux gần nhất của BH1750 #2 (-1 = lỗi/chưa đọc)
DateTime cachedDt(2026, 1, 1, 0, 0, 0);

// Mốc thời gian millis() giúp chạy đa tác vụ KHÔNG CHẶN (Non-blocking — không dùng delay() trong loop)
unsigned long lastCycleToggleMs = 0; // Mốc lần đảo Relay gần nhất (chế độ CYCLE)
unsigned long lastSensorReadMs  = 0; // Mốc lần đọc cảm biến & cập nhật LCD gần nhất
unsigned long lastWifiRetryMs   = 0; // Mốc thử nối lại Wi-Fi STA gần nhất
unsigned long lastMqttRetryMs   = 0; // Mốc thử nối lại MQTT Broker gần nhất
unsigned long lastMqttPubMs     = 0; // Mốc gửi gói telemetry MQTT định kỳ gần nhất

constexpr unsigned long SENSOR_UPDATE_MS = 500UL;   // Đọc BH1750/RTC & làm mới LCD mỗi 0.5 giây
constexpr unsigned long WIFI_RETRY_MS    = 15000UL; // Thử nối lại Wi-Fi mỗi 15 giây nếu mất sóng
constexpr unsigned long MQTT_RETRY_MS    = 5000UL;  // Thử nối lại MQTT Broker mỗi 5 giây
constexpr unsigned long MQTT_PUB_MS      = 1000UL;  // Gửi dữ liệu realtime lên MQTT mỗi 1 giây

// ================= PHẦN 4: TRANG WEB NHÚNG SẴN TRONG FLASH (PROGMEM) =================
// Cho phép mở thẳng http://<IP-ESP32> hoặc http://192.168.4.1 trên điện thoại mà không cần máy tính.
// Lưu bằng PROGMEM để không chiếm bộ nhớ RAM của ESP32.
static const char INDEX_HTML[] PROGMEM = R"rawliteral(
<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>PDUAV ESP32 IoT</title>
<style>
body{font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;margin:0;padding:16px}
.card{max-width:460px;margin:0 auto 12px;background:#1e293b;border:1px solid #334155;border-radius:10px;padding:14px}
h2,h3{margin:0 0 10px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0}
.stat{flex:1;min-width:120px;background:#0f172a;border-radius:8px;padding:10px}
.stat small{color:#94a3b8;display:block}
.stat b{font-size:18px}
button{cursor:pointer;border:0;border-radius:7px;padding:9px 14px;font-weight:600;background:#3b82f6;color:#fff}
button.off{background:#475569}
button.on{background:#10b981}
input{background:#0f172a;color:#fff;border:1px solid #475569;border-radius:6px;padding:6px 8px;width:72px}
</style>
</head>
<body>
<div class="card">
  <h2>PDUAV ESP32 IoT</h2>
  <div class="row">
    <div class="stat"><small>RTC</small><b id="rtc">--:--:--</b></div>
    <div class="stat"><small>Relay / 2 LED</small><b id="rel">--</b></div>
  </div>
  <div class="row">
    <div class="stat"><small>BH1750 #1 (0x23)</small><b id="l1">--</b></div>
    <div class="stat"><small>BH1750 #2 (0x5C)</small><b id="l2">--</b></div>
  </div>
</div>
<div class="card">
  <h3>1. Bat / Tat Thu Cong</h3>
  <div class="row">
    <button class="on" onclick="cmd({mode:'MANUAL',relay:1})">BAT 2 LED</button>
    <button class="off" onclick="cmd({mode:'MANUAL',relay:0})">TAT 2 LED</button>
  </div>
</div>
<div class="card">
  <h3>2. Chu Ky Bat / Tat (giay)</h3>
  <div class="row">
    Bat: <input id="onS" type="number" min="1" value="3"/>s
    Tat: <input id="offS" type="number" min="1" value="3"/>s
    <button onclick="cmd({mode:'CYCLE',onSec:onS.value,offSec:offS.value})">Ap dung</button>
  </div>
</div>
<div class="card">
  <h3>3. Hen Gio RTC</h3>
  <div class="row">
    Bat: <input id="sh" type="number" min="0" max="23" value="18"/>:<input id="sm" type="number" min="0" max="59" value="0"/>
    Tat: <input id="eh" type="number" min="0" max="23" value="6"/>:<input id="em" type="number" min="0" max="59" value="0"/>
  </div>
  <div class="row">
    <label><input id="ulux" type="checkbox" style="width:auto"/> Kem nguong Lux:</label>
    <input id="lth" type="number" min="0" value="50"/> lx
    <button onclick="cmd({mode:'SCHEDULE',startHour:sh.value,startMin:sm.value,endHour:eh.value,endMin:em.value,useLux:ulux.checked?1:0,luxThreshold:lth.value})">Luu lich</button>
  </div>
</div>
<div class="card">
  <h3>4. Dong Bo Gio RTC</h3>
  <button onclick="syncNow()">Dong bo theo gio dien thoai / may tinh</button>
</div>
<script>
let initForm=false;
async function poll(){
  try{
    const r=await fetch('/api/status');const d=await r.json();
    const p=n=>String(n).padStart(2,'0');
    rtc.textContent=d.rtc.ok?`${p(d.rtc.hour)}:${p(d.rtc.minute)}:${p(d.rtc.second)} ${p(d.rtc.day)}/${p(d.rtc.month)}/${d.rtc.year}`:'LOI RTC';
    rel.textContent=(d.relayOn?'DANG BAT':'DANG TAT')+' ('+d.mode+')';
    l1.textContent=d.bh1Ok?d.lux1.toFixed(1)+' lx':'LOI';
    l2.textContent=d.bh2Ok?d.lux2.toFixed(1)+' lx':'LOI';
    if(!initForm){
      onS.value=d.onSec;offS.value=d.offSec;
      sh.value=d.schedule.startHour;sm.value=d.schedule.startMin;
      eh.value=d.schedule.endHour;em.value=d.schedule.endMin;
      lth.value=d.schedule.luxThreshold;ulux.checked=d.schedule.useLux;
      initForm=true;
    }
  }catch(e){}
}
async function cmd(o){
  const body=new URLSearchParams(o);
  await fetch('/api/control',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body});
  poll();
}
async function syncNow(){
  const n=new Date();
  const body=new URLSearchParams({year:n.getFullYear(),month:n.getMonth()+1,day:n.getDate(),hour:n.getHours(),minute:n.getMinutes(),second:n.getSeconds()});
  await fetch('/api/rtc',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body});
  poll();
}
poll();setInterval(poll,1000);
</script>
</body>
</html>
)rawliteral";

// ================= PHẦN 5: CÁC HÀM ĐIỀU KHIỂN PHẦN CỨNG & LƯU FLASH =================

// Chuyển mã chế độ enum sang chuỗi chữ để gửi JSON và hiển thị
const char* modeToString(ControlMode m) {
  switch (m) {
    case MODE_MANUAL:   return "MANUAL";
    case MODE_SCHEDULE: return "SCHEDULE";
    default:            return "CYCLE";
  }
}

// Xuất mức điện áp ra chân GPIO18 để đóng/ngắt Relay (tự xử lý đảo logic nếu RELAY_ACTIVE_LOW = true)
void setRelayHardware(bool turnOn) {
  relayState = turnOn;
  bool level = RELAY_ACTIVE_LOW ? !turnOn : turnOn;
  digitalWrite(RELAY_PIN, level ? HIGH : LOW);
}

// In tròn đúng 20 ký tự lên 1 dòng của LCD2004 (tự đệm khoảng trắng phía sau để xóa chữ cũ mà KHÔNG cần lcd.clear(), giúp màn hình không bị chớp)
void lcdPrintLine(uint8_t row, const char* text) {
  char buf[21];
  snprintf(buf, sizeof(buf), "%-20.20s", text);
  lcd.setCursor(0, row);
  lcd.print(buf);
}

// Lưu toàn bộ cấu hình hiện tại vào bộ nhớ Flash NVS của ESP32 (mất điện bật lại vẫn nhớ)
void saveSettings() {
  prefs.begin("pduav_iot", false); // false = mở chế độ đọc/ghi
  prefs.putUChar("mode", static_cast<uint8_t>(currentMode));
  prefs.putBool("manOn", manualRelayTarget);
  prefs.putUInt("onSec", cycleOnSec);
  prefs.putUInt("offSec", cycleOffSec);
  prefs.putUChar("sH", schedStartHour);
  prefs.putUChar("sM", schedStartMin);
  prefs.putUChar("eH", schedEndHour);
  prefs.putUChar("eM", schedEndMin);
  prefs.putFloat("luxTh", schedLuxThreshold);
  prefs.putBool("useLux", schedUseLux);
  prefs.end();
}

// Nạp lại cấu hình đã lưu từ Flash NVS khi ESP32 khởi động (có chặn ngưỡng an toàn tránh giá trị rác)
void loadSettings() {
  prefs.begin("pduav_iot", true); // true = chỉ đọc
  uint8_t savedMode = prefs.getUChar("mode", static_cast<uint8_t>(MODE_CYCLE));
  currentMode       = (savedMode <= MODE_SCHEDULE) ? static_cast<ControlMode>(savedMode) : MODE_CYCLE;
  manualRelayTarget = prefs.getBool("manOn", false);
  cycleOnSec        = max<uint32_t>(1, prefs.getUInt("onSec", 3));
  cycleOffSec       = max<uint32_t>(1, prefs.getUInt("offSec", 3));
  schedStartHour    = min<uint8_t>(23, prefs.getUChar("sH", 18));
  schedStartMin     = min<uint8_t>(59, prefs.getUChar("sM", 0));
  schedEndHour      = min<uint8_t>(23, prefs.getUChar("eH", 6));
  schedEndMin       = min<uint8_t>(59, prefs.getUChar("eM", 0));
  schedLuxThreshold = max<float>(0.0f, prefs.getFloat("luxTh", 50.0f));
  schedUseLux       = prefs.getBool("useLux", false);
  prefs.end();
}

// Khôi phục toàn bộ cài đặt về mặc định (3s bật / 3s tắt, tắt đèn, giữ nguyên Wi-Fi đang kết nối)
void resetToDefaults() {
  currentMode       = MODE_CYCLE;
  manualRelayTarget = false;
  cycleOnSec        = 3;
  cycleOffSec       = 3;
  schedStartHour    = 18;
  schedStartMin     = 0;
  schedEndHour      = 6;
  schedEndMin       = 0;
  schedLuxThreshold = 50.0f;
  schedUseLux       = false;
  saveSettings();
  lastCycleToggleMs = millis();
  setRelayHardware(false);
}

// Khai báo nguyên mẫu hàm (forward declarations) để handleKeypadInput gọi được trước khi định nghĩa
void evaluateControlLogic(unsigned long now);
void updateLcd(unsigned long now);
void publishMqttStatusNow();

// ================= PHẦN 5B: XỬ LÝ BÀN PHÍM MA TRẬN 4x4 =================
// Được gọi liên tục trong loop() nên phản hồi ngay lập tức (< 5ms) khi nhấn phím cứng
void handleKeypadInput() {
  char key = keypad.getKey();
  if (!key) return; // Không có phím nào được nhấn

  lastKeyPressed = key;
  unsigned long now = millis();
  Serial.printf("Phim nhan: %c\n", key);

  if (key == '1') {
    // Phím [1]: Chuyển sang chế độ thủ công (MANUAL) và BẬT ngay 2 LED
    currentMode       = MODE_MANUAL;
    manualRelayTarget = true;
    setRelayHardware(true);
    saveSettings();
    Serial.println("-> [1] MANUAL: BAT 2 LED");
    updateLcd(now);
    publishMqttStatusNow();
  } else if (key == '0') {
    // Phím [0]: Chuyển sang chế độ thủ công (MANUAL) và TẮT ngay 2 LED
    currentMode       = MODE_MANUAL;
    manualRelayTarget = false;
    setRelayHardware(false);
    saveSettings();
    Serial.println("-> [0] MANUAL: TAT 2 LED");
    updateLcd(now);
    publishMqttStatusNow();
  } else if (key == '2') {
    // Phím [2]: Chuyển sang chế độ AUTO (chạy chu kỳ bật/tắt tự động)
    currentMode       = MODE_CYCLE;
    lastCycleToggleMs = now;
    setRelayHardware(true);
    saveSettings();
    Serial.printf("-> [2] AUTO (CYCLE %lus/%lus)\n",
                  static_cast<unsigned long>(cycleOnSec),
                  static_cast<unsigned long>(cycleOffSec));
    updateLcd(now);
    publishMqttStatusNow();
  } else if (key == '*') {
    // Phím [*]: Chuyển nhanh sang chế độ hẹn giờ theo đồng hồ RTC (SCHEDULE)
    currentMode = MODE_SCHEDULE;
    saveSettings();
    evaluateControlLogic(now);
    Serial.println("-> [*] AUTO (HEN GIO RTC)");
    updateLcd(now);
    publishMqttStatusNow();
  } else if (key == '3') {
    // Phím [3]: RESET toàn bộ cài đặt về mặc định (chu kỳ 3s/3s) mà không ngắt Wi-Fi
    Serial.println("-> [3] RESET MAC DINH (3s/3s)");
    resetToDefaults();
    lcdPrintLine(1, "DA RESET MAC DINH!");
    publishMqttStatusNow();
    delay(600);
    lastCycleToggleMs = millis();
    updateLcd(lastCycleToggleMs);
  }
}

// Kiểm tra giờ:phút hiện tại có nằm trong khung hẹn giờ bật đèn hay không
// Quy đổi ra tổng số phút trong ngày (0..1439) để xử lý chính xác cả khung giờ qua đêm (VD: 18:00 -> 06:00)
bool isInScheduleWindow(uint8_t hour, uint8_t minute) {
  uint16_t nowMin   = static_cast<uint16_t>(hour) * 60 + minute;
  uint16_t startMin = static_cast<uint16_t>(schedStartHour) * 60 + schedStartMin;
  uint16_t endMin   = static_cast<uint16_t>(schedEndHour) * 60 + schedEndMin;
  if (startMin == endMin) return false;
  if (startMin < endMin) {
    // Khung giờ trong cùng 1 ngày (VD: 06:00 -> 18:00)
    return nowMin >= startMin && nowMin < endMin;
  }
  // Khung giờ vắt qua nửa đêm (VD: 18:00 -> 06:00 hôm sau)
  return nowMin >= startMin || nowMin < endMin;
}

// Tính số giây đếm ngược còn lại trước lần đảo trạng thái Relay tiếp theo trong chế độ CYCLE
uint32_t getCycleRemainSec(unsigned long now) {
  if (currentMode != MODE_CYCLE) return 0;
  unsigned long periodMs = (relayState ? cycleOnSec : cycleOffSec) * 1000UL;
  unsigned long elapsed  = now - lastCycleToggleMs; // Phép trừ unsigned tự an toàn khi millis() tràn sau 49 ngày
  unsigned long remainMs = (elapsed < periodMs) ? (periodMs - elapsed) : 0;
  return static_cast<uint32_t>((remainMs + 999UL) / 1000UL); // Làm tròn lên để đếm mượt: 3 -> 2 -> 1
}

// ================= PHẦN 5C: ĐỌC CẢM BIẾN I2C & THUẬT TOÁN ĐIỀU KHIỂN =================

// Đọc thời gian từ RTC (0x68) và cường độ sáng Lux từ 2 cảm biến BH1750 (0x23 & 0x5C)
// Có cơ chế tự phục hồi: nếu cảm biến bị lỏng dây rồi cắm lại, ESP32 tự gọi begin() để kết nối lại
void readSensors() {
  // 1. Đọc đồng hồ thời gian thực RTC (0x68)
  if (!rtcReady) rtcReady = rtc.begin(&Wire);
  if (rtcReady) {
    DateTime dt = rtc.now();
    // Kiểm tra tính hợp lệ của năm (tránh giá trị lỗi 2165 khi đứt dây I2C)
    if (dt.year() >= 2000 && dt.year() <= 2099) {
      cachedDt = dt;
    } else {
      rtcReady = false;
    }
  }

  // 2. Đọc cảm biến ánh sáng BH1750 #1 (địa chỉ 0x23 — ADD nối GND)
  if (!bh1Ready) bh1Ready = lightSensor1.begin(BH1750::CONTINUOUS_HIGH_RES_MODE, BH1750_1_ADDR, &Wire);
  if (bh1Ready) {
    float v = lightSensor1.readLightLevel();
    if (v >= 0.0f) {
      cachedLux1 = v;
    } else {
      cachedLux1 = -1.0f;
      bh1Ready = false;
    }
  }

  // 3. Đọc cảm biến ánh sáng BH1750 #2 (địa chỉ 0x5C — ADD nối 3.3V)
  if (!bh2Ready) bh2Ready = lightSensor2.begin(BH1750::CONTINUOUS_HIGH_RES_MODE, BH1750_2_ADDR, &Wire);
  if (bh2Ready) {
    float v = lightSensor2.readLightLevel();
    if (v >= 0.0f) {
      cachedLux2 = v;
    } else {
      cachedLux2 = -1.0f;
      bh2Ready = false;
    }
  }
}

// Quyết định trạng thái đóng/ngắt của Relay (2 LED) dựa trên chế độ hiện hành
void evaluateControlLogic(unsigned long now) {
  // Chế độ 1: Thủ công — giữ nguyên trạng thái người dùng chọn
  if (currentMode == MODE_MANUAL) {
    if (relayState != manualRelayTarget) {
      setRelayHardware(manualRelayTarget);
    }
    return;
  }

  // Chế độ 2: Chu kỳ tự động (non-blocking) — cứ hết cycleOnSec thì tắt, hết cycleOffSec thì bật
  if (currentMode == MODE_CYCLE) {
    unsigned long periodMs = (relayState ? cycleOnSec : cycleOffSec) * 1000UL;
    if (now - lastCycleToggleMs >= periodMs) {
      lastCycleToggleMs = now;
      setRelayHardware(!relayState);
    }
    return;
  }

  // Chế độ 3: Hẹn giờ theo đồng hồ RTC (+ tùy chọn kết hợp cảm biến ánh sáng BH1750)
  bool shouldOn = false;
  if (rtcReady) {
    bool inWindow = isInScheduleWindow(cachedDt.hour(), cachedDt.minute());
    if (inWindow) {
      if (schedUseLux) {
        // Tính Lux trung bình từ các cảm biến đang hoạt động tốt
        float avgLux = -1.0f;
        if (bh1Ready && bh2Ready && cachedLux1 >= 0 && cachedLux2 >= 0) {
          avgLux = (cachedLux1 + cachedLux2) * 0.5f;
        } else if (bh1Ready && cachedLux1 >= 0) {
          avgLux = cachedLux1;
        } else if (bh2Ready && cachedLux2 >= 0) {
          avgLux = cachedLux2;
        }
        // Chỉ bật đèn khi trời tối hơn ngưỡng schedLuxThreshold (nếu lỗi cả 2 cảm biến thì ưu tiên bật theo giờ)
        shouldOn = (avgLux < 0.0f) ? true : (avgLux < schedLuxThreshold);
      } else {
        shouldOn = true;
      }
    }
  }
  if (relayState != shouldOn) {
    setRelayHardware(shouldOn);
  }
}

// Cập nhật đủ 4 dòng thông tin lên màn hình LCD2004 (không dấu để tương thích bảng mã ROM HD44780)
void updateLcd(unsigned long now) {
  char line[21];

  // Dòng 0: Đồng hồ thời gian thực HH:MM:SS  DD/MM/YYYY
  if (rtcReady) {
    snprintf(line, sizeof(line), "%02u:%02u:%02u  %02u/%02u/%04u",
             cachedDt.hour(), cachedDt.minute(), cachedDt.second(),
             cachedDt.day(), cachedDt.month(), cachedDt.year());
  } else {
    snprintf(line, sizeof(line), "RTC(68): LOI KET NOI");
  }
  lcdPrintLine(0, line);

  // Dòng 1: Trạng thái 2 LED + Chế độ đang chạy (kèm đếm ngược hoặc khung giờ)
  if (currentMode == MODE_CYCLE) {
    snprintf(line, sizeof(line), "LED:%-3s CYC  Con:%2us",
             relayState ? "ON" : "OFF",
             static_cast<unsigned int>(getCycleRemainSec(now)));
  } else if (currentMode == MODE_SCHEDULE) {
    snprintf(line, sizeof(line), "LED:%-3s %02u:%02u-%02u:%02u",
             relayState ? "ON" : "OFF",
             schedStartHour, schedStartMin, schedEndHour, schedEndMin);
  } else {
    const char* netTag = apModeActive
                             ? "AP .4.1"
                             : (WiFi.status() == WL_CONNECTED ? "WiFi OK" : "No WiFi");
    snprintf(line, sizeof(line), "LED:%-3s MAN  %s", relayState ? "ON" : "OFF", netTag);
  }
  lcdPrintLine(1, line);

  // Dòng 2: Cường độ sáng Lux của BH1750 #1 (0x23)
  if (bh1Ready && cachedLux1 >= 0.0f) {
    snprintf(line, sizeof(line), "BH1(23): %7.1f lx", cachedLux1);
  } else {
    snprintf(line, sizeof(line), "BH1(23): LOI CAM BIEN");
  }
  lcdPrintLine(2, line);

  // Dòng 3: Cường độ sáng Lux của BH1750 #2 (0x5C)
  if (bh2Ready && cachedLux2 >= 0.0f) {
    snprintf(line, sizeof(line), "BH2(5C): %7.1f lx", cachedLux2);
  } else {
    snprintf(line, sizeof(line), "BH2(5C): LOI CAM BIEN");
  }
  lcdPrintLine(3, line);
}

// ================= PHẦN 6: GIAO TIẾP HTTP (LAN/AP) & MQTT (TỪ XA INTERNET) =================

// Thêm header CORS để web PDUAV-LAB chạy ở localhost:5173 gọi API thẳng tới IP ESP32 mà không bị trình duyệt chặn
void sendCorsHeaders() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type");
}

// Đóng gói toàn bộ trạng thái mạch thành 1 chuỗi JSON chuẩn dùng chung cho cả HTTP lẫn MQTT
void formatStatusJson(char* out, size_t outSize) {
  unsigned long now = millis();
  String ipStr = apModeActive
                     ? WiFi.softAPIP().toString()
                     : ((WiFi.status() == WL_CONNECTED) ? WiFi.localIP().toString() : String("0.0.0.0"));
  int rssi = apModeActive ? -35 : ((WiFi.status() == WL_CONNECTED) ? WiFi.RSSI() : -100);

  snprintf(
      out, outSize,
      "{\"device\":\"ESP32-PDUAV-IoT\",\"ip\":\"%s\",\"rssi\":%d,\"uptimeSec\":%lu,\"lastKey\":\"%c\","
      "\"rtc\":{\"ok\":%s,\"year\":%u,\"month\":%u,\"day\":%u,\"hour\":%u,\"minute\":%u,\"second\":%u},"
      "\"bh1Ok\":%s,\"bh2Ok\":%s,\"lux1\":%.1f,\"lux2\":%.1f,"
      "\"relayOn\":%s,\"mode\":\"%s\",\"onSec\":%lu,\"offSec\":%lu,\"remainSec\":%lu,"
      "\"schedule\":{\"startHour\":%u,\"startMin\":%u,\"endHour\":%u,\"endMin\":%u,\"luxThreshold\":%.1f,\"useLux\":%s}}",
      ipStr.c_str(), rssi, static_cast<unsigned long>(now / 1000UL), lastKeyPressed,
      rtcReady ? "true" : "false",
      cachedDt.year(), cachedDt.month(), cachedDt.day(),
      cachedDt.hour(), cachedDt.minute(), cachedDt.second(),
      bh1Ready ? "true" : "false", bh2Ready ? "true" : "false",
      cachedLux1, cachedLux2,
      relayState ? "true" : "false",
      modeToString(currentMode),
      static_cast<unsigned long>(cycleOnSec),
      static_cast<unsigned long>(cycleOffSec),
      static_cast<unsigned long>(getCycleRemainSec(now)),
      schedStartHour, schedStartMin, schedEndHour, schedEndMin,
      schedLuxThreshold, schedUseLux ? "true" : "false");
}

// Đẩy ngay bản tin JSON trạng thái lên MQTT Broker (có cờ retained = true để web mới mở nhận được ngay giá trị cuối)
void publishMqttStatusNow() {
  if (!mqttClient.connected()) return;
  char json[560];
  formatStatusJson(json, sizeof(json));
  mqttClient.publish(mqttTopicStatus.c_str(), json, true);
}

// Phản hồi API GET /api/status cho trình duyệt cục bộ
void sendStatusJson() {
  sendCorsHeaders();
  char json[560];
  formatStatusJson(json, sizeof(json));
  server.send(200, "application/json", json);
}

// Tách từng tham số dạng "key=value&key2=value2" từ gói tin MQTT gửi xuống (không cần cài thư viện JSON nặng)
bool extractFormArg(const String& body, const char* key, String& outVal) {
  String needle = String(key) + "=";
  int start = 0;
  while (start < static_cast<int>(body.length())) {
    int amp = body.indexOf('&', start);
    if (amp < 0) amp = body.length();
    if (body.substring(start, amp).startsWith(needle)) {
      outVal = body.substring(start + needle.length(), amp);
      return true;
    }
    start = amp + 1;
  }
  return false;
}

// Hàm Callback tự chạy mỗi khi có lệnh từ xa gửi từ PDUAV-LAB qua MQTT Broker xuống ESP32
void handleMqttMessage(char* topic, byte* payload, unsigned int length) {
  String topicStr(topic);
  String body;
  body.reserve(length + 1);
  for (unsigned int i = 0; i < length; i++) {
    body += static_cast<char>(payload[i]);
  }

  // Lớp bảo mật PIN: nếu MQTT_PIN có đặt mật mã thì bắt buộc gói lệnh phải gửi kèm đúng pin=...
  if (strlen(MQTT_PIN) > 0) {
    String pinVal;
    if (!extractFormArg(body, "pin", pinVal) || pinVal != MQTT_PIN) {
      Serial.println("[MQTT] Tu choi lenh: sai ma PIN!");
      return;
    }
  }

  unsigned long now = millis();
  if (topicStr == mqttTopicCmd) {
    // Nhận lệnh điều khiển chế độ, bật/tắt Relay, chu kỳ giây, lịch hẹn giờ hoặc Reset
    String val;
    if (extractFormArg(body, "action", val) && val == "reset") {
      lastKeyPressed = '3';
      resetToDefaults();
      updateLcd(now);
      publishMqttStatusNow();
      return;
    }
    if (extractFormArg(body, "mode", val)) {
      val.toUpperCase();
      if (val == "MANUAL") currentMode = MODE_MANUAL;
      else if (val == "SCHEDULE") currentMode = MODE_SCHEDULE;
      else if (val == "CYCLE") {
        currentMode = MODE_CYCLE;
        lastCycleToggleMs = now;
      }
    }
    if (extractFormArg(body, "relay", val)) {
      val.toLowerCase();
      manualRelayTarget = (val == "1" || val == "true" || val == "on");
      if (currentMode == MODE_MANUAL) setRelayHardware(manualRelayTarget);
    }
    if (extractFormArg(body, "onSec", val)) {
      long v = val.toInt();
      if (v >= 1 && v <= 86400) {
        cycleOnSec = static_cast<uint32_t>(v);
        lastCycleToggleMs = now;
      }
    }
    if (extractFormArg(body, "offSec", val)) {
      long v = val.toInt();
      if (v >= 1 && v <= 86400) {
        cycleOffSec = static_cast<uint32_t>(v);
        lastCycleToggleMs = now;
      }
    }
    if (extractFormArg(body, "startHour", val)) schedStartHour = static_cast<uint8_t>(constrain(val.toInt(), 0, 23));
    if (extractFormArg(body, "startMin", val))  schedStartMin  = static_cast<uint8_t>(constrain(val.toInt(), 0, 59));
    if (extractFormArg(body, "endHour", val))   schedEndHour   = static_cast<uint8_t>(constrain(val.toInt(), 0, 23));
    if (extractFormArg(body, "endMin", val))    schedEndMin    = static_cast<uint8_t>(constrain(val.toInt(), 0, 59));
    if (extractFormArg(body, "luxThreshold", val)) {
      float th = val.toFloat();
      if (th >= 0.0f && th <= 100000.0f) schedLuxThreshold = th;
    }
    if (extractFormArg(body, "useLux", val)) {
      val.toLowerCase();
      schedUseLux = (val == "1" || val == "true" || val == "on");
    }
    saveSettings();
    evaluateControlLogic(now);
    updateLcd(now);
    publishMqttStatusNow(); // Phản hồi ngay trạng thái mới về Web
  } else if (topicStr == mqttTopicRtc && rtcReady) {
    // Nhận lệnh đồng bộ ngày/giờ cho chip RTC từ xa
    String sY, sMo, sD, sH, sMi, sS;
    if (extractFormArg(body, "year", sY) && extractFormArg(body, "month", sMo) &&
        extractFormArg(body, "day", sD) && extractFormArg(body, "hour", sH) &&
        extractFormArg(body, "minute", sMi)) {
      int yr = constrain(sY.toInt(), 2000, 2099);
      int mo = constrain(sMo.toInt(), 1, 12);
      int dy = constrain(sD.toInt(), 1, 31);
      int hr = constrain(sH.toInt(), 0, 23);
      int mn = constrain(sMi.toInt(), 0, 59);
      int sc = extractFormArg(body, "second", sS) ? constrain(sS.toInt(), 0, 59) : 0;
      rtc.adjust(DateTime(yr, mo, dy, hr, mn, sc));
      cachedDt = rtc.now();
      evaluateControlLogic(now);
      updateLcd(now);
      publishMqttStatusNow();
    }
  }
}

// Duy trì kết nối tới MQTT Broker (không chặn, tự đăng ký LWT báo offline khi mất điện/mất mạng)
void ensureMqttConnected(unsigned long now) {
  if (apModeActive || WiFi.status() != WL_CONNECTED) return;
  if (mqttClient.connected()) return;
  if (now - lastMqttRetryMs < MQTT_RETRY_MS) return;
  lastMqttRetryMs = now;

  // Tạo ClientID duy nhất từ địa chỉ MAC phần cứng của ESP32 để tránh bị đá kết nối trên Broker
  String clientId = String("esp32-") + MQTT_DEVICE_ID + "-" + String(static_cast<uint32_t>(ESP.getEfuseMac()), HEX);
  bool ok = false;
  if (strlen(MQTT_USER) > 0) {
    ok = mqttClient.connect(clientId.c_str(), MQTT_USER, MQTT_PASS, mqttTopicLwt.c_str(), 0, true, "offline");
  } else {
    ok = mqttClient.connect(clientId.c_str(), mqttTopicLwt.c_str(), 0, true, "offline");
  }

  if (ok) {
    Serial.printf("[MQTT] Da ket noi %s:%d (Device: %s)\n", MQTT_BROKER_HOST, MQTT_BROKER_PORT, MQTT_DEVICE_ID);
    mqttClient.publish(mqttTopicLwt.c_str(), "online", true); // Báo thiết bị đã trực tuyến
    mqttClient.subscribe(mqttTopicCmd.c_str());               // Lắng nghe kênh lệnh điều khiển
    mqttClient.subscribe(mqttTopicRtc.c_str());               // Lắng nghe kênh đồng bộ đồng hồ RTC
    publishMqttStatusNow();
  } else {
    Serial.printf("[MQTT] Loi ket noi (rc=%d), thu lai sau 5s...\n", mqttClient.state());
  }
}

// Xử lý yêu cầu tiền kiểm tra CORS (HTTP OPTIONS)
void handleOptions() {
  sendCorsHeaders();
  server.send(204);
}

// Xử lý API cục bộ POST/GET /api/control (dùng khi điều khiển qua LAN hoặc AP Mode 192.168.4.1)
void handleControl() {
  if (server.hasArg("action") && server.arg("action") == "reset") {
    lastKeyPressed = '3';
    resetToDefaults();
    updateLcd(millis());
    sendStatusJson();
    return;
  }

  if (server.hasArg("mode")) {
    String m = server.arg("mode");
    m.toUpperCase();
    if (m == "MANUAL") {
      currentMode = MODE_MANUAL;
    } else if (m == "SCHEDULE") {
      currentMode = MODE_SCHEDULE;
    } else if (m == "CYCLE") {
      currentMode = MODE_CYCLE;
      lastCycleToggleMs = millis();
    }
  }

  if (server.hasArg("relay")) {
    String r = server.arg("relay");
    r.toLowerCase();
    manualRelayTarget = (r == "1" || r == "true" || r == "on");
    if (currentMode == MODE_MANUAL) {
      setRelayHardware(manualRelayTarget);
    }
  }

  if (server.hasArg("onSec")) {
    long v = server.arg("onSec").toInt();
    if (v >= 1 && v <= 86400) {
      cycleOnSec = static_cast<uint32_t>(v);
      lastCycleToggleMs = millis();
    }
  }

  if (server.hasArg("offSec")) {
    long v = server.arg("offSec").toInt();
    if (v >= 1 && v <= 86400) {
      cycleOffSec = static_cast<uint32_t>(v);
      lastCycleToggleMs = millis();
    }
  }

  if (server.hasArg("startHour")) schedStartHour = static_cast<uint8_t>(constrain(server.arg("startHour").toInt(), 0, 23));
  if (server.hasArg("startMin"))  schedStartMin  = static_cast<uint8_t>(constrain(server.arg("startMin").toInt(), 0, 59));
  if (server.hasArg("endHour"))   schedEndHour   = static_cast<uint8_t>(constrain(server.arg("endHour").toInt(), 0, 23));
  if (server.hasArg("endMin"))    schedEndMin    = static_cast<uint8_t>(constrain(server.arg("endMin").toInt(), 0, 59));
  if (server.hasArg("luxThreshold")) {
    float th = server.arg("luxThreshold").toFloat();
    if (th >= 0.0f && th <= 100000.0f) schedLuxThreshold = th;
  }
  if (server.hasArg("useLux")) {
    String u = server.arg("useLux");
    u.toLowerCase();
    schedUseLux = (u == "1" || u == "true" || u == "on");
  }

  saveSettings();
  unsigned long now = millis();
  evaluateControlLogic(now);
  updateLcd(now);
  publishMqttStatusNow();
  sendStatusJson();
}

// Xử lý API cục bộ POST /api/rtc để cập nhật đồng hồ RTC từ trình duyệt
void handleRtcSet() {
  if (rtcReady && server.hasArg("year") && server.hasArg("month") && server.hasArg("day") &&
      server.hasArg("hour") && server.hasArg("minute")) {
    int yr = constrain(server.arg("year").toInt(), 2000, 2099);
    int mo = constrain(server.arg("month").toInt(), 1, 12);
    int dy = constrain(server.arg("day").toInt(), 1, 31);
    int hr = constrain(server.arg("hour").toInt(), 0, 23);
    int mn = constrain(server.arg("minute").toInt(), 0, 59);
    int sc = server.hasArg("second") ? constrain(server.arg("second").toInt(), 0, 59) : 0;

    rtc.adjust(DateTime(yr, mo, dy, hr, mn, sc));
    cachedDt = rtc.now();
    unsigned long now = millis();
    evaluateControlLogic(now);
    updateLcd(now);
    publishMqttStatusNow();
  }
  sendStatusJson();
}

// Đăng ký toàn bộ đường dẫn HTTP (Route) trên WebServer cổng 80
void setupWebServer() {
  server.on("/", HTTP_GET, []() {
    sendCorsHeaders();
    server.send_P(200, "text/html", INDEX_HTML);
  });
  server.on("/api/status", HTTP_GET, sendStatusJson);
  server.on("/api/status", HTTP_OPTIONS, handleOptions);
  server.on("/api/control", HTTP_POST, handleControl);
  server.on("/api/control", HTTP_GET, handleControl);
  server.on("/api/control", HTTP_OPTIONS, handleOptions);
  server.on("/api/rtc", HTTP_POST, handleRtcSet);
  server.on("/api/rtc", HTTP_OPTIONS, handleOptions);
  server.begin();
}

// ================= PHẦN 7: HÀM KHỞI TẠO (setup) & VÒNG LẶP CHÍNH (loop) =================
void setup() {
  Serial.begin(115200);

  // Bước 1: Đặt Relay ở trạng thái TẮT an toàn TRƯỚC khi cấu hình OUTPUT (tránh nhá đèn lúc vừa cấp nguồn)
  setRelayHardware(false);
  pinMode(RELAY_PIN, OUTPUT);
  keypad.setDebounceTime(35); // Chống dội cơ khí cho bàn phím 4x4 (35ms)

  // Bước 2: Đọc lại chế độ, chu kỳ và lịch hẹn đã lưu trong Flash NVS
  loadSettings();

  // Bước 3: Khởi tạo bus I2C (tần số chuẩn 100kHz ổn định khi ghép nhiều dây & 4 thiết bị)
  Wire.begin(I2C_SDA_PIN, I2C_SCL_PIN);
  Wire.setClock(100000);

  // Bước 4: Khởi tạo màn hình LCD2004 và in thông báo đang kết nối Wi-Fi
  lcd.init();
  lcd.backlight();
  lcdPrintLine(0, "PDUAV-LAB ESP32 IoT");
  lcdPrintLine(1, "Dang ket noi Wi-Fi..");
  lcdPrintLine(2, WIFI_SSID);
  lcdPrintLine(3, "");

  // Bước 5: Khởi tạo RTC (tự động cài giờ theo thời điểm biên dịch nếu RTC chưa chạy hoặc mất pin) + 2x BH1750
  rtcReady = rtc.begin(&Wire);
  if (rtcReady) {
    DateTime nowDt = rtc.now();
    if (!rtc.isrunning() || nowDt.year() < 2024 || nowDt.year() > 2099) {
      rtc.adjust(DateTime(F(__DATE__), F(__TIME__)));
    }
    cachedDt = rtc.now();
  }
  bh1Ready = lightSensor1.begin(BH1750::CONTINUOUS_HIGH_RES_MODE, BH1750_1_ADDR, &Wire);
  bh2Ready = lightSensor2.begin(BH1750::CONTINUOUS_HIGH_RES_MODE, BH1750_2_ADDR, &Wire);

  // Bước 6: Kết nối Wi-Fi 2.4GHz (thử tối đa 10 giây).
  //   - Nếu vào được router (STA Mode): hiển thị IP LAN & bật đồng thời HTTP + MQTT từ xa.
  //   - Nếu không vào được (VD: Wi-Fi 5GHz hoặc mất mạng): tự chuyển sang AP Mode phát Wi-Fi "PDUAV-ESP32" (IP 192.168.4.1).
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  unsigned long wifiStart = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - wifiStart < 10000UL) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    apModeActive = false;
    String ip = WiFi.localIP().toString();
    Serial.printf("Wi-Fi OK! Nhap IP nay vao PDUAV-LAB: http://%s\n", ip.c_str());
    lcdPrintLine(1, "Wi-Fi OK! IP ESP32:");
    lcdPrintLine(2, ip.c_str());
    lcdPrintLine(3, "Mo PDUAV-LAB -> IoT");
    delay(2800);
  } else {
    apModeActive = true;
    WiFi.disconnect(true);
    WiFi.mode(WIFI_AP);
    WiFi.softAP(AP_SSID, AP_PASSWORD, 1, 0, 8); // Kênh 1, không ẩn SSID, tối đa 8 thiết bị cùng lúc
    String apIp = WiFi.softAPIP().toString();
    Serial.printf("Khong ket noi duoc %s (co the la 5GHz). Da bat AP Mode!\n", WIFI_SSID);
    Serial.printf("Ket noi Wi-Fi: %s | Pass: %s | IP: http://%s\n", AP_SSID, AP_PASSWORD, apIp.c_str());
    lcdPrintLine(0, "AP Mode (2.4GHz)");
    lcdPrintLine(1, "WiFi: " AP_SSID);
    lcdPrintLine(2, "Pass: " AP_PASSWORD);
    lcdPrintLine(3, ("IP: " + apIp).c_str());
    delay(4000);
  }

  // Bước 7: Khởi động WebServer cục bộ & cấu hình MQTT Client (tăng buffer lên 768 byte cho gói JSON ~430 byte)
  setupWebServer();
  mqttClient.setServer(MQTT_BROKER_HOST, MQTT_BROKER_PORT);
  mqttClient.setBufferSize(768);
  mqttClient.setCallback(handleMqttMessage);

  // Bước 8: Đọc cảm biến lần đầu và bắt đầu chu trình điều khiển
  unsigned long now = millis();
  lastCycleToggleMs = now;
  lastSensorReadMs  = now;
  if (currentMode == MODE_CYCLE) {
    setRelayHardware(true);
  } else if (currentMode == MODE_MANUAL) {
    setRelayHardware(manualRelayTarget);
  }
  readSensors();
  evaluateControlLogic(now);
  updateLcd(now);
}

// Vòng lặp chính chạy theo kiến trúc hướng thời gian KHÔNG CHẶN (Non-blocking Event Loop)
void loop() {
  // 1. Phục vụ ngay mọi yêu cầu HTTP cục bộ từ điện thoại / PDUAV-LAB
  server.handleClient();

  // 2. Quét bàn phím ma trận 4x4 ngay lập tức (ưu tiên độ trễ thấp nhất)
  handleKeypadInput();

  unsigned long now = millis();

  // 3. Nếu đang dùng Wi-Fi router (STA) mà rớt sóng thì tự kết nối lại mỗi 15s
  if (!apModeActive && WiFi.status() != WL_CONNECTED && now - lastWifiRetryMs >= WIFI_RETRY_MS) {
    lastWifiRetryMs = now;
    WiFi.reconnect();
  }

  // 4. Duy trì kết nối MQTT từ xa qua Internet & gửi dữ liệu định kỳ mỗi 1s
  if (!apModeActive && WiFi.status() == WL_CONNECTED) {
    ensureMqttConnected(now);
    if (mqttClient.connected()) {
      mqttClient.loop(); // Xử lý gói tin MQTT đến và giữ nhịp Keep-Alive
      if (now - lastMqttPubMs >= MQTT_PUB_MS) {
        lastMqttPubMs = now;
        publishMqttStatusNow();
      }
    }
  }

  // 5. Đọc cảm biến BH1750 / RTC và làm mới màn hình LCD2004 mỗi 500ms
  if (now - lastSensorReadMs >= SENSOR_UPDATE_MS) {
    lastSensorReadMs = now;
    readSensors();
    evaluateControlLogic(now);
    updateLcd(now);
    return;
  }

  // 6. Kiểm tra chính xác mốc đảo Relay (theo từng millisecond); nếu trạng thái đổi thì cập nhật LCD & MQTT ngay
  bool prevRelay = relayState;
  evaluateControlLogic(now);
  if (relayState != prevRelay) {
    updateLcd(now);
    publishMqttStatusNow();
  }
}
