import { useState } from 'react'
import { Download, Pause, Play, RotateCcw } from 'lucide-react'
import type { SimulationState, TelemetryPoint } from '../types/lab'
import { TimeSeriesChart } from './TimeSeriesChart'

interface ChartsMonitorViewProps {
  sim: SimulationState
  telemetry: TelemetryPoint[]
  onToggleRun: () => void
  onResetBuffer: () => void
}

export function ChartsMonitorView({
  sim,
  telemetry,
  onToggleRun,
  onResetBuffer,
}: ChartsMonitorViewProps) {
  const [windowSize, setWindowSize] = useState<number>(60)

  const sliced = windowSize === 0 ? telemetry : telemetry.slice(-windowSize)

  const handleExportCsv = () => {
    const header = [
      'Data_Source',
      'RTC_Time',
      'Uptime_s',
      'Sensor1_Lux',
      'Sensor2_Lux',
      'Sensor1_ADC',
      'Sensor2_ADC',
      'Lamp1_State',
      'Lamp2_State',
      'Voltage_V',
      'Current_A',
      'Power_W',
      'Energy_Wh',
      'Battery_SOC_Pct',
      'Solar_Power_W',
    ].join(',')

    const rows = telemetry.map((p) =>
      [
        'SIMULATION',
        p.tLabel,
        p.timestampSec,
        p.lux1,
        p.lux2,
        p.adc1,
        p.adc2,
        p.lamp1On,
        p.lamp2On,
        p.voltageV,
        p.currentA,
        p.powerW,
        p.energyWh,
        p.batterySocPct,
        p.solarPowerW,
      ].join(','),
    )

    const blob = new Blob([[header, ...rows].join('\n')], {
      type: 'text/csv;charset=utf-8',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'vuon_hoa_cuc_telemetry_simulation.csv'
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="workspace-scroll">
      <div className="view-header-bar">
        <div>
          <div className="title-with-badge">
            <h2>Biểu Đồ & Giám Sát Thời Gian Thực</h2>
            <span className="sim-badge">SIMULATION</span>
          </div>
          <p className="view-subtitle">
            Theo dõi đồng thời cảm biến ánh sáng, ADC, trạng thái LED/Relay, điện áp, dòng điện, công suất, điện năng, pin và năng lượng mặt trời ({telemetry.length} mẫu).
          </p>
        </div>

        <div className="control-cluster">
          <select value={windowSize} onChange={(e) => setWindowSize(Number(e.target.value))}>
            <option value={30}>30 mẫu gần nhất</option>
            <option value={60}>60 mẫu gần nhất</option>
            <option value={150}>150 mẫu gần nhất</option>
            <option value={0}>Toàn bộ bộ nhớ đệm</option>
          </select>
          <button className={sim.running ? 'btn-warn' : 'btn-primary'} onClick={onToggleRun}>
            {sim.running ? <Pause size={14} /> : <Play size={14} />}
            {sim.running ? 'Dừng' : 'Tiếp tục'}
          </button>
          <button className="btn-secondary" onClick={onResetBuffer}>
            <RotateCcw size={14} /> Reset biểu đồ
          </button>
          <button className="btn-secondary" onClick={handleExportCsv}>
            <Download size={14} /> Xuất CSV
          </button>
        </div>
      </div>

      <div className="charts-grid-2x">
        <TimeSeriesChart
          title="1. Cường độ Ánh sáng (Lux)"
          subtitle="BH1750 #1 (0x23) & BH1750 #2 (0x5C) [SIMULATION]"
          data={sliced}
          series={[
            { key: 'lux1', label: 'Cảm biến 1', color: '#f59e0b', unit: ' lx' },
            { key: 'lux2', label: 'Cảm biến 2', color: '#fbbf24', unit: ' lx' },
          ]}
        />
        <TimeSeriesChart
          title="2. Tín hiệu ADC 12-bit (MKE-S02)"
          subtitle="IO35 (A0) & IO34 (A1) · 0–4095 [SIMULATION]"
          data={sliced}
          series={[
            { key: 'adc1', label: 'ADC IO35', color: '#38bdf8' },
            { key: 'adc2', label: 'ADC IO34', color: '#818cf8' },
          ]}
        />
        <TimeSeriesChart
          title="3. Trạng thái Đèn / LED (ON = 1, OFF = 0)"
          subtitle="GPIO 16 (Luống 1) & GPIO 17 (Luống 2) [SIMULATION]"
          data={sliced}
          series={[
            { key: 'lamp1On', label: 'Luống 1 (IO16)', color: '#10b981', stepped: true },
            { key: 'lamp2On', label: 'Luống 2 (IO17)', color: '#3b82f6', stepped: true },
          ]}
        />
        <TimeSeriesChart
          title="4. Điện áp (V) & Dòng điện (A)"
          subtitle="Điện áp hệ thống và dòng tải [SIMULATION]"
          data={sliced}
          series={[
            { key: 'voltageV', label: 'Điện áp', color: '#ef4444', unit: ' V' },
            { key: 'currentA', label: 'Dòng điện (×10)', color: '#06b6d4', unit: ' A' },
          ]}
        />
        <TimeSeriesChart
          title="5. Công suất (W) & Điện năng tiêu thụ (Wh)"
          subtitle="Tổng phụ tải và năng lượng tích lũy [SIMULATION]"
          data={sliced}
          series={[
            { key: 'powerW', label: 'Công suất', color: '#3b82f6', unit: ' W' },
            { key: 'energyWh', label: 'Điện năng', color: '#a855f7', unit: ' Wh' },
          ]}
        />
        <TimeSeriesChart
          title="6. Dung lượng Pin (%) & Năng lượng Mặt trời (W)"
          subtitle="Cân bằng sạc/xả mô phỏng [SIMULATION]"
          data={sliced}
          series={[
            { key: 'batterySocPct', label: 'Pin SOC', color: '#10b981', unit: '%' },
            { key: 'solarPowerW', label: 'Solar PV', color: '#eab308', unit: ' W' },
          ]}
        />
      </div>
    </div>
  )
}
