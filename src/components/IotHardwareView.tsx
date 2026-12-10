import { useState } from 'react'
import {
  CalendarClock,
  Check,
  ChevronDown,
  Clock,
  Code2,
  Copy,
  ExternalLink,
  Globe,
  Lightbulb,
  Power,
  RefreshCw,
  Repeat,
  RotateCcw,
  Sun,
  Wifi,
  WifiOff,
} from 'lucide-react'
import esp32WifiFirmwareRaw from '../../firmware/esp32_iot_controller/esp32_iot_controller.ino?raw'
import {
  normalizeDeviceBaseUrl,
  type IotConnectionState,
  type IotControlPayload,
  type IotDeviceStatus,
  type IotRtcPayload,
} from '../engine/iotClient'
import type { TelemetryPoint } from '../types/lab'
import { TimeSeriesChart } from './TimeSeriesChart'

interface IotHardwareViewProps {
  transport: 'lan' | 'mqtt'
  onChangeTransport: (t: 'lan' | 'mqtt') => void
  host: string
  onChangeHost: (host: string) => void
  mqttBrokerUrl: string
  onChangeMqttBrokerUrl: (url: string) => void
  mqttDeviceId: string
  onChangeMqttDeviceId: (id: string) => void
  mqttPin: string
  onChangeMqttPin: (pin: string) => void
  mqttDeviceOnline: boolean
  connectionState: IotConnectionState
  status: IotDeviceStatus | null
  telemetry: TelemetryPoint[]
  error: string | null
  pollMs: number
  onChangePollMs: (ms: number) => void
  lastSyncAt: string | null
  busyAction: string | null
  onConnect: () => void
  onDisconnect: () => void
  onRefreshNow: () => void
  onSendControl: (payload: IotControlPayload, label: string) => Promise<void>
  onSyncRtc: (payload: IotRtcPayload, label: string) => Promise<void>
  onOpenFirmwareInEditor: (code: string) => void
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function getTodayDateString(): string {
  const now = new Date()
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
}

function getNowTimeString(): string {
  const now = new Date()
  return `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`
}

export function IotHardwareView({
  transport,
  onChangeTransport,
  host,
  onChangeHost,
  mqttBrokerUrl,
  onChangeMqttBrokerUrl,
  mqttDeviceId,
  onChangeMqttDeviceId,
  mqttPin,
  onChangeMqttPin,
  mqttDeviceOnline,
  connectionState,
  status,
  telemetry,
  error,
  pollMs,
  onChangePollMs,
  lastSyncAt,
  busyAction,
  onConnect,
  onDisconnect,
  onRefreshNow,
  onSendControl,
  onSyncRtc,
  onOpenFirmwareInEditor,
}: IotHardwareViewProps) {
  const [onSecInput, setOnSecInput] = useState<number>(3)
  const [offSecInput, setOffSecInput] = useState<number>(3)
  const [startTimeInput, setStartTimeInput] = useState<string>('18:00')
  const [endTimeInput, setEndTimeInput] = useState<string>('06:00')
  const [useLuxInput, setUseLuxInput] = useState<boolean>(false)
  const [luxThresholdInput, setLuxThresholdInput] = useState<number>(50)
  const [manualDateInput, setManualDateInput] = useState<string>(getTodayDateString)
  const [manualTimeInput, setManualTimeInput] = useState<string>(getNowTimeString)
  const [copiedFirmware, setCopiedFirmware] = useState<boolean>(false)
  const [syncedFromDeviceIp, setSyncedFromDeviceIp] = useState<string>('')

  if (status && status.ip && status.ip !== syncedFromDeviceIp) {
    setSyncedFromDeviceIp(status.ip)
    setOnSecInput(status.onSec)
    setOffSecInput(status.offSec)
    setStartTimeInput(`${pad2(status.startHour)}:${pad2(status.startMin)}`)
    setEndTimeInput(`${pad2(status.endHour)}:${pad2(status.endMin)}`)
    setUseLuxInput(status.useLux)
    setLuxThresholdInput(status.luxThreshold)
  }

  const isConnected = connectionState === 'connected'
  const isConnecting = connectionState === 'connecting'
  const isBusy = busyAction !== null

  let safeDeviceUrl: string | null
  try {
    safeDeviceUrl = normalizeDeviceBaseUrl(host)
  } catch {
    safeDeviceUrl = null
  }

  const rtcDisplay = status
    ? status.rtcOk
      ? `${pad2(status.hour)}:${pad2(status.minute)}:${pad2(status.second)}`
      : 'LỖI RTC'
    : '--:--:--'

  const rtcDateDisplay =
    status && status.rtcOk
      ? `${pad2(status.day)}/${pad2(status.month)}/${status.year}`
      : '0x68'

  const handleApplyCycle = async (customOn?: number, customOff?: number) => {
    const nextOn = Math.max(1, Math.round(customOn ?? onSecInput))
    const nextOff = Math.max(1, Math.round(customOff ?? offSecInput))
    setOnSecInput(nextOn)
    setOffSecInput(nextOff)
    await onSendControl(
      { mode: 'CYCLE', onSec: nextOn, offSec: nextOff },
      `Chu kỳ ${nextOn}s BẬT / ${nextOff}s TẮT`,
    )
  }

  const handleApplySchedule = async () => {
    const [sH, sM] = startTimeInput.split(':').map((v) => Number(v) || 0)
    const [eH, eM] = endTimeInput.split(':').map((v) => Number(v) || 0)
    await onSendControl(
      {
        mode: 'SCHEDULE',
        startHour: sH,
        startMin: sM,
        endHour: eH,
        endMin: eM,
        useLux: useLuxInput,
        luxThreshold: Math.max(0, Number(luxThresholdInput) || 0),
      },
      `Hẹn giờ ${pad2(sH)}:${pad2(sM)}–${pad2(eH)}:${pad2(eM)}`,
    )
  }

  const handleSyncPcClock = async () => {
    const now = new Date()
    await onSyncRtc(
      {
        year: now.getFullYear(),
        month: now.getMonth() + 1,
        day: now.getDate(),
        hour: now.getHours(),
        minute: now.getMinutes(),
        second: now.getSeconds(),
      },
      'Đã đồng bộ RTC theo máy tính',
    )
  }

  const handleSyncManualClock = async () => {
    const [yr, mo, dy] = manualDateInput.split('-').map((v) => Number(v) || 0)
    const [hr, mn, sc = 0] = manualTimeInput.split(':').map((v) => Number(v) || 0)
    if (!yr || !mo || !dy) return
    await onSyncRtc(
      { year: yr, month: mo, day: dy, hour: hr, minute: mn, second: sc },
      `RTC: ${pad2(hr)}:${pad2(mn)}:${pad2(sc)} ${pad2(dy)}/${pad2(mo)}/${yr}`,
    )
  }

  const handleCopyFirmware = async () => {
    try {
      await navigator.clipboard.writeText(esp32WifiFirmwareRaw)
      setCopiedFirmware(true)
      window.setTimeout(() => setCopiedFirmware(false), 2000)
    } catch {
      onOpenFirmwareInEditor(esp32WifiFirmwareRaw)
    }
  }

  return (
    <div className="workspace-scroll iot-workspace">
      {/* Compact Header + Transport Switch + Connection Strip */}
      <div className="view-header-bar iot-header-compact">
        <div className="title-with-badge">
          <h2>IoT · ESP32</h2>
          <div className="segmented-control" role="group" aria-label="Kiểu kết nối ESP32">
            <button
              className={transport === 'lan' ? 'active' : ''}
              onClick={() => onChangeTransport('lan')}
              title="Kết nối trực tiếp qua IP nội bộ / AP Mode (192.168.4.1)"
            >
              <Wifi size={12} /> LAN / AP
            </button>
            <button
              className={transport === 'mqtt' ? 'active' : ''}
              onClick={() => onChangeTransport('mqtt')}
              title="Điều khiển từ xa qua Internet bằng MQTT (WSS)"
            >
              <Globe size={12} /> Từ xa (MQTT)
            </button>
          </div>
          <span
            className={`hw-badge ${
              isConnected
                ? transport === 'mqtt' && !mqttDeviceOnline
                  ? 'warn-badge'
                  : 'online-hw'
                : 'offline-hw'
            }`}
          >
            {isConnected
              ? transport === 'mqtt'
                ? mqttDeviceOnline
                  ? `MQTT LIVE${lastSyncAt ? ` · ${lastSyncAt}` : ''}`
                  : 'BROKER OK · CHỜ ESP32'
                : `LIVE · ${status?.rssi ?? '--'} dBm${lastSyncAt ? ` · ${lastSyncAt}` : ''}`
              : isConnecting
                ? 'ĐANG KẾT NỐI...'
                : 'OFFLINE'}
          </span>
        </div>

        <div className="control-cluster iot-toolbar-connect">
          {transport === 'lan' ? (
            <>
              <div className="iot-ip-group">
                <input
                  id="esp32-host-input"
                  aria-label="Địa chỉ IP ESP32"
                  type="text"
                  placeholder="192.168.4.1"
                  value={host}
                  onChange={(e) => onChangeHost(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !isConnected) onConnect()
                  }}
                />
                {host.trim() !== '192.168.4.1' && !isConnected && (
                  <button
                    type="button"
                    className="btn-secondary iot-ap-pill"
                    onClick={() => onChangeHost('192.168.4.1')}
                    title="Dùng IP mặc định AP Mode (PDUAV-ESP32)"
                  >
                    AP .4.1
                  </button>
                )}
              </div>

              <select
                aria-label="Chu kỳ đọc dữ liệu"
                value={pollMs}
                onChange={(e) => onChangePollMs(Number(e.target.value))}
              >
                <option value={500}>0.5s</option>
                <option value={1000}>1s</option>
                <option value={2000}>2s</option>
              </select>
            </>
          ) : (
            <div className="iot-ip-group">
              <input
                aria-label="Mã thiết bị MQTT (Device ID)"
                type="text"
                placeholder="pduav-esp32-01"
                value={mqttDeviceId}
                disabled={isConnected}
                onChange={(e) => onChangeMqttDeviceId(e.target.value)}
                title="Mã kênh thiết bị phải khớp MQTT_DEVICE_ID trên ESP32"
              />
              <input
                aria-label="Mã PIN bảo vệ"
                type="password"
                className="iot-pin-input"
                placeholder="PIN (tùy chọn)"
                value={mqttPin}
                disabled={isConnected}
                onChange={(e) => onChangeMqttPin(e.target.value)}
                title="Mã PIN bảo vệ khớp MQTT_PIN trong wifi_config.h của ESP32"
              />
            </div>
          )}

          {isConnected ? (
            <>
              {transport === 'lan' && (
                <button
                  className="btn-secondary"
                  onClick={onRefreshNow}
                  disabled={isBusy}
                  title="Đọc dữ liệu ngay"
                >
                  <RefreshCw size={13} />
                </button>
              )}
              <button className="btn-warn" onClick={onDisconnect}>
                <WifiOff size={13} /> Ngắt
              </button>
              {transport === 'lan' && safeDeviceUrl && (
                <a
                  className="btn-secondary iot-ext-link"
                  href={safeDeviceUrl}
                  target="_blank"
                  rel="noreferrer"
                  title="Mở giao diện trực tiếp trên ESP32"
                >
                  <ExternalLink size={13} />
                </a>
              )}
            </>
          ) : (
            <button className="btn-primary" onClick={onConnect} disabled={isConnecting}>
              {transport === 'mqtt' ? <Globe size={13} /> : <Wifi size={13} />}{' '}
              {isConnecting ? 'Đang nối...' : 'Kết nối'}
            </button>
          )}
        </div>
      </div>

      {transport === 'mqtt' && (
        <div className="eng-panel iot-mqtt-bar">
          <label className="iot-mqtt-broker-field">
            <span>MQTT Broker (WSS):</span>
            <input
              type="text"
              value={mqttBrokerUrl}
              disabled={isConnected}
              onChange={(e) => onChangeMqttBrokerUrl(e.target.value)}
              placeholder="wss://broker.emqx.io:8084/mqtt"
            />
          </label>
          <span className="muted-sub mono">
            Topic: pduav/{mqttDeviceId.trim() || 'pduav-esp32-01'}/cmd
          </span>
        </div>
      )}

      {error && <div className="iot-error-banner">{error}</div>}

      {/* 4 Compact Live Telemetry Cards */}
      <div className="iot-kpi-strip">
        <div className={`metric-box iot-kpi-card ${status?.relayOn ? 'iot-kpi-active' : ''}`}>
          <div className="metric-top">
            <span>Relay GPIO18 · 2 LED</span>
            <Lightbulb size={14} />
          </div>
          <div className="iot-kpi-main">
            <strong className={status?.relayOn ? 'status-ok' : ''}>
              {status ? (status.relayOn ? 'BẬT' : 'TẮT') : '--'}
            </strong>
            <span className="iot-kpi-sub">
              {status
                ? status.mode === 'CYCLE'
                  ? `CYCLE ${status.onSec}s/${status.offSec}s · ${status.remainSec}s`
                  : status.mode === 'SCHEDULE'
                    ? `${pad2(status.startHour)}:${pad2(status.startMin)}–${pad2(status.endHour)}:${pad2(status.endMin)}`
                    : 'MANUAL'
                : 'Chờ kết nối'}
            </span>
          </div>
        </div>

        <div className="metric-box iot-kpi-card">
          <div className="metric-top">
            <span>RTC (0x68)</span>
            <Clock size={14} />
          </div>
          <div className="iot-kpi-main">
            <strong className="mono">{rtcDisplay}</strong>
            <span className="iot-kpi-sub mono">{rtcDateDisplay}</span>
          </div>
        </div>

        <div className="metric-box iot-kpi-card">
          <div className="metric-top">
            <span>BH1750 #1 (0x23)</span>
            <Sun size={14} />
          </div>
          <div className="iot-kpi-main">
            <strong className="mono">
              {status ? (status.bh1Ok && status.lux1 >= 0 ? `${status.lux1.toFixed(1)} lx` : 'LỖI') : '--'}
            </strong>
            <span className="iot-kpi-sub">ADD → GND · 3.3V</span>
          </div>
        </div>

        <div className="metric-box iot-kpi-card">
          <div className="metric-top">
            <span>BH1750 #2 (0x5C)</span>
            <Sun size={14} />
          </div>
          <div className="iot-kpi-main">
            <strong className="mono">
              {status ? (status.bh2Ok && status.lux2 >= 0 ? `${status.lux2.toFixed(1)} lx` : 'LỖI') : '--'}
            </strong>
            <span className="iot-kpi-sub">ADD → 3.3V</span>
          </div>
        </div>
      </div>

      {/* 2x2 Compact Control Panels */}
      <div className="iot-control-grid">
        {/* 1. Manual ON/OFF + Keypad 4x4 Shortcuts */}
        <div className={`eng-panel iot-card ${status?.mode === 'MANUAL' ? 'iot-card-active' : ''}`}>
          <div className="iot-panel-head">
            <h3>
              <Power size={14} /> Bật / Tắt &amp; Phím 4×4
            </h3>
            <div className="control-cluster">
              {status && status.lastKey !== '-' && (
                <span className="hw-badge">Phím: {status.lastKey}</span>
              )}
              {status?.mode === 'MANUAL' && <span className="hw-badge online-hw">ACTIVE</span>}
            </div>
          </div>
          <div className="iot-toggle-pair">
            <button
              className={`iot-power-btn ${status?.relayOn ? 'is-on' : ''}`}
              disabled={!isConnected || isBusy}
              onClick={() => onSendControl({ mode: 'MANUAL', relay: true }, '[1] BẬT 2 LED')}
            >
              <Lightbulb size={15} /> [1] BẬT
            </button>
            <button
              className={`iot-power-btn off-btn ${status && !status.relayOn ? 'is-off' : ''}`}
              disabled={!isConnected || isBusy}
              onClick={() => onSendControl({ mode: 'MANUAL', relay: false }, '[0] TẮT 2 LED')}
            >
              <Power size={15} /> [0] TẮT
            </button>
          </div>
          <div className="iot-preset-row">
            <button
              className="btn-secondary iot-chip-btn"
              disabled={!isConnected || isBusy}
              onClick={() => onSendControl({ mode: 'CYCLE' }, '[2] AUTO (Chu kỳ)')}
            >
              <Repeat size={11} /> [2] AUTO
            </button>
            <button
              className="btn-secondary iot-chip-btn"
              disabled={!isConnected || isBusy}
              onClick={() => onSendControl({ mode: 'SCHEDULE' }, '[*] Hẹn giờ RTC')}
            >
              <CalendarClock size={11} /> [*] Lịch RTC
            </button>
            <button
              className="btn-secondary iot-chip-btn"
              disabled={!isConnected || isBusy}
              onClick={async () => {
                setOnSecInput(3)
                setOffSecInput(3)
                await onSendControl({ action: 'reset' }, '[3] Đã RESET mặc định (3s/3s)')
              }}
            >
              <RotateCcw size={11} /> [3] RESET
            </button>
          </div>
        </div>

        {/* 2. Cycle ON/OFF */}
        <div className={`eng-panel iot-card ${status?.mode === 'CYCLE' ? 'iot-card-active' : ''}`}>
          <div className="iot-panel-head">
            <h3>
              <Repeat size={14} /> Chu Kỳ Bật / Tắt
            </h3>
            {status?.mode === 'CYCLE' && <span className="hw-badge online-hw">ACTIVE</span>}
          </div>
          <div className="iot-inline-inputs">
            <label>
              Bật (s)
              <input
                type="number"
                min={1}
                max={86400}
                value={onSecInput}
                onChange={(e) => setOnSecInput(Math.max(1, Number(e.target.value) || 1))}
              />
            </label>
            <label>
              Tắt (s)
              <input
                type="number"
                min={1}
                max={86400}
                value={offSecInput}
                onChange={(e) => setOffSecInput(Math.max(1, Number(e.target.value) || 1))}
              />
            </label>
            <button
              className="btn-primary"
              disabled={!isConnected || isBusy}
              onClick={() => handleApplyCycle()}
            >
              Áp dụng
            </button>
          </div>
          <div className="iot-preset-row">
            {[
              [3, 3],
              [5, 5],
              [10, 10],
              [30, 30],
            ].map(([onVal, offVal]) => (
              <button
                key={`${onVal}-${offVal}`}
                className="btn-secondary iot-chip-btn"
                disabled={!isConnected || isBusy}
                onClick={() => handleApplyCycle(onVal, offVal)}
              >
                {onVal}s/{offVal}s
              </button>
            ))}
          </div>
        </div>

        {/* 3. RTC Schedule + Lux */}
        <div className={`eng-panel iot-card ${status?.mode === 'SCHEDULE' ? 'iot-card-active' : ''}`}>
          <div className="iot-panel-head">
            <h3>
              <CalendarClock size={14} /> Hẹn Giờ RTC
            </h3>
            {status?.mode === 'SCHEDULE' && <span className="hw-badge online-hw">ACTIVE</span>}
          </div>
          <div className="iot-inline-inputs">
            <label>
              Bật lúc
              <input
                type="time"
                value={startTimeInput}
                onChange={(e) => setStartTimeInput(e.target.value)}
              />
            </label>
            <label>
              Tắt lúc
              <input
                type="time"
                value={endTimeInput}
                onChange={(e) => setEndTimeInput(e.target.value)}
              />
            </label>
            <button
              className="btn-primary"
              disabled={!isConnected || isBusy}
              onClick={handleApplySchedule}
            >
              Lưu lịch
            </button>
          </div>
          <div className="iot-inline-inputs iot-lux-row">
            <label className="iot-checkbox-label">
              <input
                type="checkbox"
                checked={useLuxInput}
                onChange={(e) => setUseLuxInput(e.target.checked)}
              />
              Bật khi Lux &lt;
            </label>
            <input
              type="number"
              className="iot-lux-input"
              aria-label="Ngưỡng Lux"
              min={0}
              max={100000}
              disabled={!useLuxInput}
              value={luxThresholdInput}
              onChange={(e) => setLuxThresholdInput(Math.max(0, Number(e.target.value) || 0))}
            />
            <span className="muted-sub">lx</span>
          </div>
        </div>

        {/* 4. RTC Time Sync */}
        <div className="eng-panel iot-card">
          <div className="iot-panel-head">
            <h3>
              <Clock size={14} /> Đồng Bộ Giờ RTC
            </h3>
            <button
              className="btn-primary iot-chip-btn"
              disabled={!isConnected || isBusy}
              onClick={handleSyncPcClock}
            >
              Theo máy tính
            </button>
          </div>
          <div className="iot-inline-inputs">
            <label>
              Ngày
              <input
                type="date"
                value={manualDateInput}
                onChange={(e) => setManualDateInput(e.target.value)}
              />
            </label>
            <label>
              Giờ
              <input
                type="time"
                step={1}
                value={manualTimeInput}
                onChange={(e) => setManualTimeInput(e.target.value)}
              />
            </label>
            <button
              className="btn-secondary"
              disabled={!isConnected || isBusy}
              onClick={handleSyncManualClock}
            >
              Đặt giờ
            </button>
          </div>
        </div>
      </div>

      {/* Live Dual-BH1750 Telemetry Chart */}
      <div className="iot-live-chart">
        <TimeSeriesChart
          title="Cường Độ Sáng Thời Gian Thực (BH1750 #1 & #2) · Trạng Thái 2 LED"
          data={telemetry}
          series={[
            { key: 'lux1', label: 'BH1750 #1 (0x23)', color: '#f59e0b', unit: ' lx' },
            { key: 'lux2', label: 'BH1750 #2 (0x5C)', color: '#38bdf8', unit: ' lx' },
            { key: 'lamp1On', label: 'Relay LED', color: '#10b981', unit: '', stepped: true, scaleMax: 2 },
          ]}
          height={155}
        />
      </div>

      {/* Collapsible Firmware Drawer (valid accessible HTML without nested buttons in summary) */}
      <details className="eng-panel iot-firmware-drawer">
        <summary className="iot-drawer-summary">
          <span>
            <ChevronDown size={14} /> Firmware ESP32 Wi-Fi (<code>esp32_iot_controller.ino</code>)
          </span>
          <span className="muted-sub">Nhấn để mở / sao chép</span>
        </summary>
        <div className="iot-btn-row">
          <button type="button" className="btn-secondary iot-chip-btn" onClick={handleCopyFirmware}>
            {copiedFirmware ? <Check size={12} /> : <Copy size={12} />}
            {copiedFirmware ? 'Đã chép' : 'Sao chép Firmware'}
          </button>
          <button
            type="button"
            className="btn-secondary iot-chip-btn"
            onClick={() => onOpenFirmwareInEditor(esp32WifiFirmwareRaw)}
          >
            <Code2 size={12} /> Mở trong Editor
          </button>
        </div>
        <ol className="iot-steps-list">
          <li>
            Mở <code>firmware/esp32_iot_controller/esp32_iot_controller.ino</code> trong Arduino IDE và nạp vào ESP32.
          </li>
          <li>
            Kết nối máy tính vào Wi-Fi <code>PDUAV-ESP32</code> (IP <code>192.168.4.1</code>) hoặc Wi-Fi LAN 2.4GHz trên LCD2004.
          </li>
          <li>Nhập IP vào thanh phía trên và bấm <strong>Kết nối</strong>.</li>
        </ol>
      </details>
    </div>
  )
}
