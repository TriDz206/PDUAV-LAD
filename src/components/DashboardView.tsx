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
  Wifi,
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
  onOpenIot: () => void
}

export function DashboardView({
  sim,
  telemetry,
  onToggleRun,
  onReset,
  onSetMode,
  onOpenIot,
}: DashboardViewProps) {
  const isLive = sim.simTag === 'LIVE HARDWARE'
  const activeLampCount = sim.lamps.filter((l) => l.isOn).length
  const z1On = sim.lamps.some((l) => l.zone === 1 && l.isOn)
  const z2On = sim.lamps.some((l) => l.zone === 2 && l.isOn)
  const uptimeMin = Math.floor(sim.uptimeSeconds / 60)
  const uptimeSec = sim.uptimeSeconds % 60
  const rtcText = `${String(sim.hour).padStart(2, '0')}:${String(sim.minute).padStart(2, '0')}:${String(sim.second).padStart(2, '0')}`
  const rtcDateText = `${String(sim.day).padStart(2, '0')}/${String(sim.month).padStart(2, '0')}/${sim.year}`

  return (
    <div className="workspace-scroll">
      <div className="view-header-bar">
        <div className="title-with-badge">
          <h2>Dashboard</h2>
          <span className={isLive ? 'hw-badge online-hw' : 'sim-badge'}>
            {isLive ? 'LIVE WI-FI' : 'SIMULATION'}
          </span>
        </div>

        <div className="control-cluster">
          {isLive ? (
            <button className="btn-primary" onClick={onOpenIot}>
              <Wifi size={14} /> Bảng điều khiển IoT
            </button>
          ) : (
            <>
              <button className={sim.running ? 'btn-warn' : 'btn-primary'} onClick={onToggleRun}>
                {sim.running ? <Pause size={14} /> : <Play size={14} />}
                {sim.running ? 'Pause' : 'Start'}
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
            </>
          )}
        </div>
      </div>

      {isLive ? (
        <>
          <div className="telemetry-grid">
            <div className="metric-box">
              <div className="metric-top">
                <span>ESP32 Wi-Fi</span>
                <Cpu size={15} />
              </div>
              <strong className="status-ok">{sim.esp32Status}</strong>
              <small>
                Uptime {String(uptimeMin).padStart(2, '0')}m {String(uptimeSec).padStart(2, '0')}s
              </small>
            </div>

            <div className="metric-box">
              <div className="metric-top">
                <span>Relay GPIO18 · 2 LED</span>
                <Lightbulb size={15} />
              </div>
              <strong className={activeLampCount > 0 ? 'status-ok' : ''}>
                {activeLampCount > 0 ? 'ĐANG BẬT' : 'ĐANG TẮT'}
              </strong>
              <small>Chế độ: {sim.mode}</small>
            </div>

            <div className="metric-box">
              <div className="metric-top">
                <span>BH1750 #1 (0x23)</span>
                <Sun size={15} />
              </div>
              <strong className="mono">{sim.sensor1Lux.toFixed(1)} lx</strong>
              <small>ADD → GND · I2C 3.3V</small>
            </div>

            <div className="metric-box">
              <div className="metric-top">
                <span>BH1750 #2 (0x5C)</span>
                <Sun size={15} />
              </div>
              <strong className="mono">{sim.sensor2Lux.toFixed(1)} lx</strong>
              <small>ADD → 3.3V · I2C 3.3V</small>
            </div>

            <div className="metric-box">
              <div className="metric-top">
                <span>Đồng hồ RTC (0x68)</span>
                <Clock size={15} />
              </div>
              <strong className="mono">{rtcText}</strong>
              <small>{rtcDateText}</small>
            </div>

            <div className="metric-box">
              <div className="metric-top">
                <span>Ánh sáng trung bình</span>
                <Activity size={15} />
              </div>
              <strong className="mono">{sim.ambientLux.toFixed(1)} lx</strong>
              <small>Ngưỡng: {sim.zones[0].luxThreshold} lx</small>
            </div>
          </div>

          <div className="dashboard-charts-row">
            <TimeSeriesChart
              title="Cảm biến ánh sáng BH1750 #1 & #2 (Lux)"
              data={telemetry}
              series={[
                { key: 'lux1', label: 'BH1750 #1 (0x23)', color: '#f59e0b', unit: ' lx' },
                { key: 'lux2', label: 'BH1750 #2 (0x5C)', color: '#38bdf8', unit: ' lx' },
              ]}
              height={220}
            />
            <TimeSeriesChart
              title="Trạng thái Relay / 2 LED & Ánh sáng"
              data={telemetry}
              series={[
                { key: 'lux1', label: 'BH1750 #1', color: '#f59e0b', unit: ' lx' },
                {
                  key: 'lamp1On',
                  label: '2 LED (ON/OFF)',
                  color: '#10b981',
                  unit: '',
                  stepped: true,
                  scaleMax: 2,
                },
              ]}
              height={220}
            />
          </div>
        </>
      ) : (
        <>
          <div className="telemetry-grid">
            <div className="metric-box">
              <div className="metric-top">
                <span>Trạng thái</span>
                <Activity size={15} />
              </div>
              <strong className={sim.running ? 'status-ok' : 'status-warn'}>
                {sim.running ? 'RUNNING' : 'STANDBY'}
              </strong>
              <small>Tốc độ: {sim.speedMultiplier}×</small>
            </div>

            <div className="metric-box">
              <div className="metric-top">
                <span>ESP32</span>
                <Cpu size={15} />
              </div>
              <strong>{sim.esp32Status}</strong>
              <small>ESP-WROOM-32E (240MHz)</small>
            </div>

            <div className="metric-box">
              <div className="metric-top">
                <span>Điều khiển</span>
                <Zap size={15} />
              </div>
              <strong>{sim.mode}</strong>
              <small>
                L1: {sim.zones[0].startHour}:00–{sim.zones[0].endHour}:00 · L2:{' '}
                {sim.zones[1].startHour}:00–{String(sim.zones[1].endHour).padStart(2, '0')}:00
              </small>
            </div>

            <div className="metric-box">
              <div className="metric-top">
                <span>Đèn / LED</span>
                <Lightbulb size={15} />
              </div>
              <strong className={activeLampCount > 0 ? 'status-ok' : ''}>
                {activeLampCount}/{sim.lamps.length} BẬT
              </strong>
              <small>
                L1 (IO16): {z1On ? 'BẬT' : 'TẮT'} · L2 (IO17): {z2On ? 'BẬT' : 'TẮT'}
              </small>
            </div>

            <div className="metric-box">
              <div className="metric-top">
                <span>Ánh sáng</span>
                <Sun size={15} />
              </div>
              <strong className="mono">{sim.ambientLux.toFixed(1)} lx</strong>
              <small>
                IO35: {sim.sensor1Adc} · IO34: {sim.sensor2Adc}
              </small>
            </div>

            <div className="metric-box">
              <div className="metric-top">
                <span>RTC (0x68)</span>
                <Clock size={15} />
              </div>
              <strong className="mono">{rtcText}</strong>
              <small>
                {rtcDateText} · Pin: {sim.rtcBackupOk ? 'Tốt' : 'Yếu'}
              </small>
            </div>

            <div className="metric-box">
              <div className="metric-top">
                <span>Nguồn & Tải</span>
                <Zap size={15} />
              </div>
              <strong className="mono">
                {sim.busVoltageV.toFixed(1)}V · {sim.loadPowerW.toFixed(2)}W
              </strong>
              <small>
                {sim.loadCurrentA.toFixed(2)} A · {sim.energyWh.toFixed(2)} Wh
              </small>
            </div>

            <div className="metric-box">
              <div className="metric-top">
                <span>Pin & Solar</span>
                <BatteryCharging size={15} />
              </div>
              <strong className="mono">
                {sim.batterySocPct.toFixed(0)}% · {sim.solarPowerW.toFixed(1)}W
              </strong>
              <small>
                {sim.batteryVoltageV.toFixed(2)}V · {sim.weather}
              </small>
            </div>
          </div>

          <div className="dashboard-charts-row">
            <TimeSeriesChart
              title="Ánh sáng (Lux) & Công suất tải (W)"
              data={telemetry}
              series={[
                { key: 'lux1', label: 'BH1750/Môi trường', color: '#f59e0b', unit: ' lx' },
                { key: 'powerW', label: 'Công suất tải', color: '#3b82f6', unit: ' W' },
              ]}
              height={210}
            />
            <TimeSeriesChart
              title="Pin dự phòng (%) & Solar (W)"
              data={telemetry}
              series={[
                { key: 'batterySocPct', label: 'Pin SOC', color: '#10b981', unit: '%' },
                { key: 'solarPowerW', label: 'Solar PV', color: '#eab308', unit: ' W' },
                {
                  key: 'lamp1On',
                  label: 'Đèn L1 (ON/OFF)',
                  color: '#6366f1',
                  unit: '',
                  stepped: true,
                  scaleMax: 2,
                },
              ]}
              height={210}
            />
          </div>
        </>
      )}
    </div>
  )
}
