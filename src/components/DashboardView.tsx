import {
  Activity,
  BatteryCharging,
  Clock,
  Cpu,
  Lightbulb,
  Pause,
  Play,
  RotateCcw,
  Sun,
  Zap,
} from 'lucide-react'
import type { ControlMode, SimulationState, TelemetryPoint } from '../types/lab'
import { TimeSeriesChart } from './TimeSeriesChart'

interface DashboardViewProps {
  sim: SimulationState
  telemetry: TelemetryPoint[]
  onToggleRun: () => void
  onReset: () => void
  onSetMode: (mode: ControlMode) => void
  onGoToTab: (tab: 'simulation' | 'twin' | 'charts' | 'circuit') => void
}

export function DashboardView({
  sim,
  telemetry,
  onToggleRun,
  onReset,
  onSetMode,
  onGoToTab,
}: DashboardViewProps) {
  const activeLampCount = sim.lamps.filter((l) => l.isOn).length
  const z1On = sim.lamps.some((l) => l.zone === 1 && l.isOn)
  const z2On = sim.lamps.some((l) => l.zone === 2 && l.isOn)
  const uptimeMin = Math.floor(sim.uptimeSeconds / 60)
  const uptimeSec = sim.uptimeSeconds % 60
  const rtcText = `${String(sim.day).padStart(2, '0')}/${String(sim.month).padStart(2, '0')}/${sim.year} ${String(sim.hour).padStart(2, '0')}:${String(sim.minute).padStart(2, '0')}:${String(sim.second).padStart(2, '0')}`

  const profileLabel =
    sim.hardwareProfile === 'bh1750_relay'
      ? '2× BH1750 + MKE-M05 Relay (AC 220V)'
      : sim.hardwareProfile === 'mkes02_led'
        ? '2× MKE-S02 LDR + MKE-M01 LED (5VDC)'
        : 'Hỗn hợp: BH1750 + Relay & LED'

  return (
    <div className="workspace-scroll">
      <div className="view-header-bar">
        <div>
          <div className="title-with-badge">
            <h2>Dashboard Tổng Quan Hệ Thống</h2>
            <span className="sim-badge">SIMULATION</span>
            <span className="hw-badge offline-hw">NO REAL HARDWARE CONNECTED</span>
          </div>
          <p className="view-subtitle">
            Giám sát hệ thống chiếu sáng tự động vườn hoa cúc · Cấu hình phần cứng: <strong>{profileLabel}</strong>
          </p>
        </div>

        <div className="control-cluster">
          <button className={sim.running ? 'btn-warn' : 'btn-primary'} onClick={onToggleRun}>
            {sim.running ? <Pause size={14} /> : <Play size={14} />}
            {sim.running ? 'Pause' : 'Start Simulation'}
          </button>
          <button className="btn-secondary" onClick={onReset}>
            <RotateCcw size={14} /> Reset
          </button>
          <div className="segmented-control">
            <button
              className={sim.mode === 'AUTO' ? 'active' : ''}
              onClick={() => onSetMode('AUTO')}
            >
              AUTO
            </button>
            <button
              className={sim.mode === 'MANUAL' ? 'active' : ''}
              onClick={() => onSetMode('MANUAL')}
            >
              MANUAL
            </button>
          </div>
        </div>
      </div>

      <div className="telemetry-grid">
        <div className="metric-box">
          <div className="metric-top">
            <span>Trạng thái hệ thống</span>
            <Activity size={15} />
          </div>
          <strong className={sim.running ? 'status-ok' : 'status-warn'}>
            {sim.running ? 'RUNNING [SIM]' : 'STANDBY [SIM]'}
          </strong>
          <small>Tốc độ thời gian: {sim.speedMultiplier}×</small>
        </div>

        <div className="metric-box">
          <div className="metric-top">
            <span>Trạng thái ESP32</span>
            <Cpu size={15} />
          </div>
          <strong>{sim.esp32Status}</strong>
          <small>Vietduino ESP32-WROOM-32E (240MHz)</small>
        </div>

        <div className="metric-box">
          <div className="metric-top">
            <span>Chế độ điều khiển</span>
            <Zap size={15} />
          </div>
          <strong>{sim.mode}</strong>
          <small>
            Luống 1: {sim.zones[0].startHour}:00–{sim.zones[0].endHour}:00 · Luống 2: {sim.zones[1].startHour}:00–{String(sim.zones[1].endHour).padStart(2, '0')}:00
          </small>
        </div>

        <div className="metric-box">
          <div className="metric-top">
            <span>Trạng thái Đèn / LED</span>
            <Lightbulb size={15} />
          </div>
          <strong className={activeLampCount > 0 ? 'status-ok' : ''}>
            {activeLampCount}/{sim.lamps.length} ĐANG BẬT
          </strong>
          <small>
            Luống 1 (IO16): {z1On ? 'BẬT' : 'TẮT'} · Luống 2 (IO17): {z2On ? 'BẬT' : 'TẮT'}
          </small>
        </div>

        <div className="metric-box">
          <div className="metric-top">
            <span>Độ sáng môi trường</span>
            <Sun size={15} />
          </div>
          <strong>{sim.ambientLux.toFixed(1)} lx</strong>
          <small>
            ADC1 IO35: {sim.sensor1Adc} · IO34: {sim.sensor2Adc}
          </small>
        </div>

        <div className="metric-box">
          <div className="metric-top">
            <span>Thời gian RTC (MKE-M09)</span>
            <Clock size={15} />
          </div>
          <strong className="mono">{rtcText}</strong>
          <small>DS1307 I2C (0x68) · Pin CR2032: {sim.rtcBackupOk ? 'Tốt' : 'Yếu'}</small>
        </div>

        <div className="metric-box">
          <div className="metric-top">
            <span>Nguồn & Điện áp</span>
            <Zap size={15} />
          </div>
          <strong className="mono">
            {sim.busVoltageV.toFixed(1)} VDC {sim.acVoltageV > 0 ? `/ ${sim.acVoltageV} VAC` : ''}
          </strong>
          <small>
            Trạng thái: {sim.acVoltageV > 0 ? 'Buck 5V + Lưới AC [SIM]' : 'Buck 5V DC [SIM]'}
          </small>
        </div>

        <div className="metric-box">
          <div className="metric-top">
            <span>Dòng điện & Công suất</span>
            <Activity size={15} />
          </div>
          <strong className="mono">
            {sim.loadCurrentA.toFixed(3)} A · {sim.loadPowerW.toFixed(2)} W
          </strong>
          <small>Điện năng tiêu thụ: {sim.energyWh.toFixed(2)} Wh [SIM]</small>
        </div>

        <div className="metric-box">
          <div className="metric-top">
            <span>Trạng thái Pin dự phòng</span>
            <BatteryCharging size={15} />
          </div>
          <strong className="mono">
            {sim.batterySocPct.toFixed(1)}% ({sim.batteryVoltageV.toFixed(2)}V)
          </strong>
          <small>Trạng thái: {sim.batteryState} [SIM]</small>
        </div>

        <div className="metric-box">
          <div className="metric-top">
            <span>Năng lượng mặt trời</span>
            <Sun size={15} />
          </div>
          <strong className="mono">{sim.solarPowerW.toFixed(2)} W</strong>
          <small>Bức xạ: {sim.solarIrradianceWm2.toFixed(0)} W/m² · Thời tiết: {sim.weather}</small>
        </div>

        <div className="metric-box">
          <div className="metric-top">
            <span>Thời gian hoạt động</span>
            <Clock size={15} />
          </div>
          <strong className="mono">
            {String(uptimeMin).padStart(2, '0')}m {String(uptimeSec).padStart(2, '0')}s
          </strong>
          <small>Phiên mô phỏng hiện tại [SIMULATION]</small>
        </div>
      </div>

      <div className="dashboard-charts-row">
        <TimeSeriesChart
          title="Diễn biến Ánh sáng (Lux) & Công suất tải (W)"
          subtitle="Dữ liệu SIMULATION theo thời gian"
          data={telemetry}
          series={[
            { key: 'lux1', label: 'BH1750/Môi trường', color: '#f59e0b', unit: ' lx' },
            { key: 'powerW', label: 'Công suất tải', color: '#3b82f6', unit: ' W' },
          ]}
          height={210}
        />
        <TimeSeriesChart
          title="Pin dự phòng (%) & Năng lượng Mặt trời (W)"
          subtitle="Cân bằng năng lượng SIMULATION"
          data={telemetry}
          series={[
            { key: 'batterySocPct', label: 'Pin SOC', color: '#10b981', unit: '%' },
            { key: 'solarPowerW', label: 'Solar PV', color: '#eab308', unit: ' W' },
            { key: 'lamp1On', label: 'Đèn L1 (ON/OFF)', color: '#6366f1', unit: '', stepped: true, scaleMax: 2 },
          ]}
          height={210}
        />
      </div>

      <div className="eng-panel quick-links-panel">
        <div className="panel-inline-row">
          <div>
            <h4>Truy cập nhanh các phân hệ kỹ thuật</h4>
            <p className="muted-sub">
              Mọi thay đổi về ánh sáng, thời gian RTC, keypad hoặc cấu hình đèn đều đồng bộ trực tiếp giữa các phân hệ.
            </p>
          </div>
          <div className="quick-btn-group">
            <button className="btn-secondary" onClick={() => onGoToTab('simulation')}>
              Mở Mô phỏng Vườn Hoa Cúc
            </button>
            <button className="btn-secondary" onClick={() => onGoToTab('twin')}>
              Mở Sensor & LCD2004/Keypad
            </button>
            <button className="btn-secondary" onClick={() => onGoToTab('circuit')}>
              Kiểm tra Sơ đồ Đấu nối
            </button>
            <button className="btn-secondary" onClick={() => onGoToTab('charts')}>
              Xem Đầy đủ Biểu đồ & CSV
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
