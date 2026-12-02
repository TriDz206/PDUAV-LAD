import { Download, FileCode, FileSpreadsheet, FileText, FolderOpen, Printer, Save } from 'lucide-react'
import { runCircuitErc } from '../engine/erc'
import type {
  HardwareComponent,
  PlacedPart,
  ProjectBundle,
  SimulationState,
  TelemetryPoint,
  Wire,
} from '../types/lab'

interface ReportsProjectsViewProps {
  projectName: string
  setProjectName: (name: string) => void
  catalog: HardwareComponent[]
  parts: PlacedPart[]
  wires: Wire[]
  code: string
  sim: SimulationState
  telemetry: TelemetryPoint[]
  onSaveToLocal: () => void
  onCreateNewProject: () => void
  onLoadProjectBundle: (bundle: ProjectBundle) => void
}

export function ReportsProjectsView({
  projectName,
  setProjectName,
  catalog,
  parts,
  wires,
  code,
  sim,
  telemetry,
  onSaveToLocal,
  onCreateNewProject,
  onLoadProjectBundle,
}: ReportsProjectsViewProps) {
  const erc = runCircuitErc(catalog, parts, wires)
  const realParts = catalog.filter((c) => c.isRealProjectPart)

  const downloadFile = (filename: string, content: string, mime: string) => {
    const blob = new Blob([content], { type: mime })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleExportProjectJson = () => {
    const bundle: ProjectBundle = {
      version: '2.0.0',
      projectName,
      savedAt: new Date().toISOString(),
      hardwareProfile: sim.hardwareProfile,
      parts,
      wires,
      code,
      zones: sim.zones,
      lampCount: sim.lampCount,
      customComponents: catalog.filter((c) => c.isCustom),
    }
    downloadFile(
      `${projectName.toLowerCase().replace(/\s+/g, '-')}.pduav.json`,
      JSON.stringify(bundle, null, 2),
      'application/json',
    )
  }

  const handleOpenProjectJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as ProjectBundle
        if (parsed && Array.isArray(parsed.parts) && Array.isArray(parsed.wires)) {
          onLoadProjectBundle(parsed)
        }
      } catch {
        // Ignore invalid project JSON
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  const handleExportCsv = () => {
    const header =
      'Source,RTC_Time,Uptime_s,Lux1,Lux2,ADC1,ADC2,Lamp1,Lamp2,Voltage_V,Current_A,Power_W,Energy_Wh,Battery_SOC,Solar_W'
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
    downloadFile('bao-cao-so-lieu-simulation.csv', [header, ...rows].join('\n'), 'text/csv;charset=utf-8')
  }

  const handleExportMarkdownReport = () => {
    const md = [
      `# BÁO CÁO NGHIÊN CỨU & MÔ PHỎNG: ${projectName}`,
      `- Ngày xuất: ${new Date().toLocaleString('vi-VN')}`,
      `- Cấu hình phần cứng: ${sim.hardwareProfile}`,
      `- Chú ý dữ liệu: Số liệu vận hành gắn nhãn **SIMULATION** (mô phỏng phần mềm, chưa đo từ phần cứng thật).`,
      '',
      '## 1. Danh sách linh kiện thực tế',
      ...realParts.map((c) => `- **${c.name}** (${c.model}) — ${c.voltage} · ${c.interfaceType}`),
      '',
      '## 2. Cấu hình lịch chiếu sáng vườn hoa cúc',
      `- Luống 1: ${sim.zones[0].startHour}:${String(sim.zones[0].startMin).padStart(2, '0')} – ${sim.zones[0].endHour}:${String(sim.zones[0].endMin).padStart(2, '0')} (Ngưỡng ${sim.zones[0].luxThreshold} lx)`,
      `- Luống 2: ${sim.zones[1].startHour}:${String(sim.zones[1].startMin).padStart(2, '0')} – ${sim.zones[1].endHour}:${String(sim.zones[1].endMin).padStart(2, '0')} (Ngưỡng ${sim.zones[1].luxThreshold} lx)`,
      '',
      '## 3. Kết quả kiểm tra sơ đồ (ERC)',
      ...erc.map((i) => `- [${i.severity.toUpperCase()}] ${i.title}: ${i.detail}`),
      '',
      '## 4. Số liệu mô phỏng hiện tại [SIMULATION]',
      `- Độ sáng môi trường: ${sim.ambientLux.toFixed(1)} lx`,
      `- Công suất tải: ${sim.loadPowerW.toFixed(2)} W · Dòng: ${sim.loadCurrentA.toFixed(3)} A`,
      `- Điện năng tích lũy: ${sim.energyWh.toFixed(2)} Wh · Pin SOC: ${sim.batterySocPct.toFixed(1)}%`,
    ].join('\n')

    downloadFile('bao-cao-nghien-cuu-hoa-cuc.md', md, 'text/markdown;charset=utf-8')
  }

  return (
    <div className="workspace-scroll">
      <div className="view-header-bar no-print">
        <div>
          <h2>Quản Lý Dự Án & Xuất Báo Cáo</h2>
          <p className="view-subtitle">
            Tạo, lưu, mở toàn bộ dự án (.pduav.json) và xuất code .ino, dữ liệu .csv, báo cáo nghiên cứu (.md / in PDF).
          </p>
        </div>
      </div>

      <div className="reports-grid no-print">
        <div className="eng-panel">
          <h3>Quản lý Dự án</h3>
          <div className="control-group">
            <label>
              Tên dự án hiện tại
              <input value={projectName} onChange={(e) => setProjectName(e.target.value)} />
            </label>
          </div>
          <div className="action-wrap">
            <button className="btn-primary" onClick={onSaveToLocal}>
              <Save size={14} /> Lưu cục bộ
            </button>
            <button className="btn-secondary" onClick={handleExportProjectJson}>
              <Download size={14} /> Lưu file dự án (.json)
            </button>
            <label className="btn-secondary file-btn">
              <FolderOpen size={14} /> Mở file dự án
              <input type="file" accept=".json" onChange={handleOpenProjectJson} hidden />
            </label>
            <button className="btn-secondary" onClick={onCreateNewProject}>
              + Tạo dự án mới
            </button>
          </div>
        </div>

        <div className="eng-panel">
          <h3>Xuất Dữ liệu, Code & Báo cáo</h3>
          <div className="action-wrap">
            <button className="btn-primary" onClick={() => window.print()}>
              <Printer size={14} /> Xuất PDF / In Báo Cáo
            </button>
            <button className="btn-secondary" onClick={handleExportMarkdownReport}>
              <FileText size={14} /> Xuất Báo cáo (.md)
            </button>
            <button className="btn-secondary" onClick={handleExportCsv}>
              <FileSpreadsheet size={14} /> Xuất Dữ liệu (.csv)
            </button>
            <button
              className="btn-secondary"
              onClick={() => downloadFile('vuon_hoa_cuc_esp32.ino', code, 'text/plain;charset=utf-8')}
            >
              <FileCode size={14} /> Xuất Code (.ino)
            </button>
          </div>
          <p className="muted-sub" style={{ marginTop: 10 }}>
            Để xuất ảnh chụp 3D chất lượng cao (.png), mở mục <strong>Thiết kế 3D</strong> và nhấn <strong>Chụp ảnh 3D</strong>.
          </p>
        </div>
      </div>

      {/* Printable Engineering Report Preview */}
      <div className="eng-panel printable-report">
        <div className="report-banner">
          <div>
            <h3>BẢN XEM TRƯỚC BÁO CÁO NGHIÊN CỨU KỸ THUẬT</h3>
            <p className="muted-sub">
              Đề tài: {projectName} · Nguồn dữ liệu: SIMULATION & Thực tế ảnh linh kiện
            </p>
          </div>
          <span className="sim-badge">SIMULATION REPORT</span>
        </div>

        <h4>1. Bảng Linh Kiện Phần Cứng Thực Tế</h4>
        <table className="eng-table">
          <thead>
            <tr>
              <th>Linh kiện</th>
              <th>Model</th>
              <th>Điện áp</th>
              <th>Giao tiếp</th>
              <th>Trạng thái dữ liệu</th>
            </tr>
          </thead>
          <tbody>
            {realParts.map((c) => (
              <tr key={c.id}>
                <td>{c.name}</td>
                <td className="mono">{c.model}</td>
                <td>{c.voltage}</td>
                <td>{c.interfaceType}</td>
                <td>{c.images.front ? 'Có ảnh thật' : 'Chưa có ảnh thật'}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <h4>2. Thông Số Cấu Hình & Số Liệu Mô Phỏng [SIMULATION]</h4>
        <div className="spec-kv-list">
          <div><span>Chế độ điều khiển</span><strong>{sim.mode}</strong></div>
          <div><span>Cấu hình phần cứng</span><strong>{sim.hardwareProfile}</strong></div>
          <div><span>Độ sáng môi trường</span><strong>{sim.ambientLux.toFixed(1)} lx</strong></div>
          <div><span>Công suất / Điện năng</span><strong>{sim.loadPowerW.toFixed(2)} W · {sim.energyWh.toFixed(2)} Wh</strong></div>
          <div><span>Pin dự phòng / Solar</span><strong>{sim.batterySocPct.toFixed(1)}% · {sim.solarPowerW.toFixed(2)} W</strong></div>
          <div><span>Kiểm tra ERC sơ đồ</span><strong>{erc.filter((i) => i.severity === 'error').length} lỗi · {parts.length} linh kiện · {wires.length} dây</strong></div>
        </div>
      </div>
    </div>
  )
}
