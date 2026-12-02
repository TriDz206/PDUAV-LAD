import { useEffect, useMemo, useState } from 'react'
import {
  Activity,
  Bot,
  Box,
  Calculator,
  ChevronLeft,
  ChevronRight,
  Code2,
  Cpu,
  FileBarChart,
  Flower2,
  LayoutDashboard,
  Library,
  Moon,
  Pause,
  Play,
  Save,
  Sun,
  Workflow,
} from 'lucide-react'
import './App.css'
import { DEFAULT_HARDWARE_CATALOG } from './data/hardwareCatalog'
import {
  advanceSimulationTick,
  buildLamps,
  buildTelemetryPoint,
  createInitialSimState,
  evaluateSimulationOutputs,
} from './engine/simulation'
import { buildPresetChrysanthemumCircuit } from './engine/erc'
import { generateChrysanthemumCode, generateCodeFromCircuit } from './engine/codeGen'
import type {
  ControlMode,
  HardwareComponent,
  HardwareProfile,
  PlacedPart,
  ProjectBundle,
  SimulationState,
  TelemetryPoint,
  ThemeMode,
  Wire,
  WorkspaceTab,
} from './types/lab'
import { DashboardView } from './components/DashboardView'
import { GardenSimulationView } from './components/GardenSimulationView'
import { HardwareTwinView } from './components/HardwareTwinView'
import { ComponentLibraryView } from './components/ComponentLibraryView'
import { ThreeDWorkspace } from './components/ThreeDWorkspace'
import { CircuitWorkspace } from './components/CircuitWorkspace'
import { CodeEditorView } from './components/CodeEditorView'
import { ChartsMonitorView } from './components/ChartsMonitorView'
import { EngineeringCalculatorView } from './components/EngineeringCalculatorView'
import { AiAssistantView } from './components/AiAssistantView'
import { ReportsProjectsView } from './components/ReportsProjectsView'

const STORAGE_KEY = 'pduav-lighting-project-v2'
const CUSTOM_LIB_KEY = 'pduav-custom-components-v2'

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem('pduav-theme')
    return saved === 'light' ? 'light' : 'dark'
  })
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('dashboard')

  const [customComponents, setCustomComponents] = useState<HardwareComponent[]>(() => {
    try {
      const raw = localStorage.getItem(CUSTOM_LIB_KEY)
      return raw ? (JSON.parse(raw) as HardwareComponent[]) : []
    } catch {
      return []
    }
  })

  const catalog = useMemo(
    () => [...DEFAULT_HARDWARE_CATALOG, ...customComponents],
    [customComponents],
  )

  const [projectName, setProjectName] = useState('Mô hình Chiếu sáng Vườn Hoa Cúc')
  const [saveNotice, setSaveNotice] = useState('Đã đồng bộ cục bộ')
  const [sim, setSim] = useState<SimulationState>(() => createInitialSimState())
  const [telemetry, setTelemetry] = useState<TelemetryPoint[]>(() => [
    buildTelemetryPoint(createInitialSimState()),
  ])

  const [parts, setParts] = useState<PlacedPart[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as ProjectBundle
        if (Array.isArray(parsed.parts) && parsed.parts.length > 0) return parsed.parts
      }
    } catch {
      // Fallback to preset
    }
    return buildPresetChrysanthemumCircuit(DEFAULT_HARDWARE_CATALOG, 'bh1750_relay').parts
  })

  const [wires, setWires] = useState<Wire[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as ProjectBundle
        if (Array.isArray(parsed.wires) && parsed.parts.length > 0) return parsed.wires
      }
    } catch {
      // Fallback to preset
    }
    return buildPresetChrysanthemumCircuit(DEFAULT_HARDWARE_CATALOG, 'bh1750_relay').wires
  })

  const [board, setBoard] = useState('Vietduino ESP32 (ESP-WROOM-32E)')
  const [code, setCode] = useState<string>(() => {
    const savedCode = localStorage.getItem('pduav-code')
    return savedCode || generateChrysanthemumCode(createInitialSimState())
  })

  // Apply theme attribute
  useEffect(() => {
    localStorage.setItem('pduav-theme', theme)
  }, [theme])

  // Simulation tick loop
  useEffect(() => {
    if (!sim.running) return
    const timer = window.setInterval(() => {
      setSim((prev) => {
        const next = advanceSimulationTick(prev, 1)
        setTelemetry((hist) => [...hist.slice(-399), buildTelemetryPoint(next)])
        return next
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [sim.running])

  const updateSim = (updater: (prev: SimulationState) => SimulationState) => {
    setSim((prev) => {
      const next = evaluateSimulationOutputs(updater(prev))
      return next
    })
  }

  const handleToggleRun = () => {
    setSim((prev) =>
      evaluateSimulationOutputs({
        ...prev,
        running: !prev.running,
      }),
    )
  }

  const handleResetSimulation = () => {
    const fresh = createInitialSimState()
    setSim((prev) =>
      evaluateSimulationOutputs({
        ...fresh,
        hardwareProfile: prev.hardwareProfile,
        lamps: buildLamps(prev.lampCount, prev.hardwareProfile),
        lampCount: prev.lampCount,
      }),
    )
    setTelemetry([buildTelemetryPoint(fresh)])
  }

  const handleSetMode = (mode: ControlMode) => {
    updateSim((prev) => ({ ...prev, mode }))
  }

  const handleChangeLampCount = (count: number) => {
    updateSim((prev) => ({
      ...prev,
      lampCount: count,
      lamps: buildLamps(count, prev.hardwareProfile, prev.lamps),
    }))
  }

  const handleChangeProfile = (profile: HardwareProfile) => {
    updateSim((prev) => ({
      ...prev,
      hardwareProfile: profile,
      lamps: buildLamps(prev.lampCount, profile, prev.lamps),
    }))
  }

  const handleLoadPresetCircuit = () => {
    const preset = buildPresetChrysanthemumCircuit(catalog, sim.hardwareProfile)
    setParts(preset.parts)
    setWires(preset.wires)
    setSaveNotice('Đã nạp sơ đồ mẫu Vườn Hoa Cúc')
  }

  const handleAddCustomComponent = (comp: HardwareComponent) => {
    setCustomComponents((prev) => {
      const next = [...prev, comp]
      localStorage.setItem(CUSTOM_LIB_KEY, JSON.stringify(next))
      return next
    })
  }

  const handleSaveProjectLocal = () => {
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
      customComponents,
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(bundle))
    localStorage.setItem('pduav-code', code)
    setSaveNotice(`Đã lưu lúc ${new Date().toLocaleTimeString()}`)
  }

  const handleCreateNewProject = () => {
    setProjectName('Dự án Chiếu sáng Mới')
    setParts([])
    setWires([])
    handleResetSimulation()
    setSaveNotice('Đã tạo dự án trống mới')
  }

  const handleLoadProjectBundle = (bundle: ProjectBundle) => {
    setProjectName(bundle.projectName || 'Dự án đã nhập')
    setParts(bundle.parts)
    setWires(bundle.wires)
    if (bundle.code) setCode(bundle.code)
    if (bundle.customComponents?.length) {
      setCustomComponents(bundle.customComponents)
      localStorage.setItem(CUSTOM_LIB_KEY, JSON.stringify(bundle.customComponents))
    }
    updateSim((prev) => ({
      ...prev,
      hardwareProfile: bundle.hardwareProfile || prev.hardwareProfile,
      zones: bundle.zones || prev.zones,
      lampCount: bundle.lampCount || prev.lampCount,
      lamps: buildLamps(
        bundle.lampCount || prev.lampCount,
        bundle.hardwareProfile || prev.hardwareProfile,
      ),
    }))
    setSaveNotice(`Đã mở dự án: ${bundle.projectName}`)
  }

  const navItems: Array<{
    id: WorkspaceTab
    label: string
    Icon: typeof LayoutDashboard
    badge?: string
  }> = [
    { id: 'dashboard', label: 'Dashboard', Icon: LayoutDashboard },
    { id: 'simulation', label: 'Mô phỏng Vườn', Icon: Flower2 },
    { id: 'twin', label: 'Linh kiện & Twin', Icon: Cpu },
    { id: 'library', label: 'Thư viện LK', Icon: Library, badge: String(catalog.length) },
    { id: 'view3d', label: 'Thiết kế 3D', Icon: Box },
    {
      id: 'circuit',
      label: 'Sơ đồ Đấu nối',
      Icon: Workflow,
    },
    { id: 'code', label: 'Lập trình ESP32', Icon: Code2 },
    { id: 'charts', label: 'Biểu đồ & CSV', Icon: Activity },
    { id: 'calculator', label: 'Tính toán KT', Icon: Calculator },
    { id: 'assistant', label: 'AI Kỹ thuật', Icon: Bot },
    { id: 'reports', label: 'Dự án & Báo cáo', Icon: FileBarChart },
  ]

  const activeLampCount = sim.lamps.filter((l) => l.isOn).length

  return (
    <div className={`app-shell theme-${theme}`}>
      {/* Desktop Title / Command Bar */}
      <header className="topbar no-print">
        <div className="brand">
          <div className="brand-icon">P</div>
          <div>
            <strong>
              PDUAV <span>LAB</span>
            </strong>
            <small>Smart Lighting Engineering Studio</small>
          </div>
        </div>

        <div className="project-name">
          <strong>{projectName}</strong>
          <span className="save-status">● {saveNotice}</span>
        </div>

        <div className="top-actions">
          <select
            aria-label="Cấu hình phần cứng"
            value={sim.hardwareProfile}
            onChange={(e) => handleChangeProfile(e.target.value as HardwareProfile)}
          >
            <option value="bh1750_relay">Cấu hình: BH1750 + MKE-M05 Relay</option>
            <option value="mkes02_led">Cấu hình: MKE-S02 LDR + MKE-M01 LED</option>
            <option value="hybrid">Cấu hình: Hỗn hợp</option>
          </select>

          <button className={sim.running ? 'btn-warn' : 'primary-btn'} onClick={handleToggleRun}>
            {sim.running ? <Pause size={13} /> : <Play size={13} />}
            {sim.running ? 'Pause Sim' : 'Start Sim'}
          </button>

          <button onClick={handleSaveProjectLocal} title="Lưu dự án cục bộ">
            <Save size={13} /> Lưu
          </button>

          <button
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title="Chuyển Dark / Light Mode"
          >
            {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
          </button>
        </div>
      </header>

      {/* Main Desktop Shell */}
      <div className={`desktop-body ${sidebarCollapsed ? 'nav-collapsed' : ''}`}>
        {/* Collapsible Engineering Navigation Sidebar */}
        <nav className={`app-sidebar no-print ${sidebarCollapsed ? 'collapsed' : ''}`}>
          <div className="sidebar-head">
            {!sidebarCollapsed && <span>WORKSPACE</span>}
            <button
              className="collapse-btn"
              onClick={() => setSidebarCollapsed((c) => !c)}
              title={sidebarCollapsed ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên'}
            >
              {sidebarCollapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
            </button>
          </div>

          <div className="sidebar-nav-list">
            {navItems.map(({ id, label, Icon, badge }) => (
              <button
                key={id}
                className={`nav-item ${activeTab === id ? 'active' : ''}`}
                onClick={() => setActiveTab(id)}
                title={label}
              >
                <Icon size={17} />
                {!sidebarCollapsed && <span className="nav-label">{label}</span>}
                {!sidebarCollapsed && badge && <span className="nav-badge">{badge}</span>}
              </button>
            ))}
          </div>

          {!sidebarCollapsed && (
            <div className="sidebar-footer-card">
              <div className="sim-badge">SIMULATION</div>
              <small>
                RTC: {String(sim.hour).padStart(2, '0')}:{String(sim.minute).padStart(2, '0')}
              </small>
              <small>
                Ánh sáng: {sim.ambientLux.toFixed(1)} lx · Đèn: {activeLampCount}/{sim.lampCount}
              </small>
            </div>
          )}
        </nav>

        {/* Active Workspace Area */}
        <main className="main-workspace">
          {activeTab === 'dashboard' && (
            <DashboardView
              sim={sim}
              telemetry={telemetry}
              onToggleRun={handleToggleRun}
              onReset={handleResetSimulation}
              onSetMode={handleSetMode}
              onGoToTab={(t) => setActiveTab(t)}
            />
          )}

          {activeTab === 'simulation' && (
            <GardenSimulationView
              sim={sim}
              onUpdateSim={updateSim}
              onToggleRun={handleToggleRun}
              onSetMode={handleSetMode}
              onChangeLampCount={handleChangeLampCount}
              onChangeProfile={handleChangeProfile}
            />
          )}

          {activeTab === 'twin' && (
            <HardwareTwinView components={catalog} sim={sim} onUpdateSim={updateSim} />
          )}

          {activeTab === 'library' && (
            <ComponentLibraryView
              catalog={catalog}
              onAddComponent={handleAddCustomComponent}
              onInsertToCircuit={(comp) => {
                setParts((p) => [
                  ...p,
                  {
                    id: Date.now() + Math.floor(Math.random() * 1000),
                    type: comp.type,
                    name: comp.name,
                    model: comp.model,
                    x: 240 + (p.length % 4) * 160,
                    y: 120 + Math.floor(p.length / 4) * 130,
                    rotation: 0,
                    pins: comp.pins.length,
                  },
                ])
                setActiveTab('circuit')
              }}
            />
          )}

          {activeTab === 'view3d' && (
            <ThreeDWorkspace
              sim={sim}
              catalog={catalog}
              parts={parts}
              setParts={setParts}
              wires={wires}
              setWires={setWires}
            />
          )}

          {activeTab === 'circuit' && (
            <CircuitWorkspace
              catalog={catalog}
              parts={parts}
              setParts={setParts}
              wires={wires}
              setWires={setWires}
              onLoadPreset={handleLoadPresetCircuit}
              onGenerateCodeFromCircuit={() => {
                setCode(generateCodeFromCircuit(parts, wires, sim))
                setActiveTab('code')
              }}
            />
          )}

          {activeTab === 'code' && (
            <CodeEditorView
              code={code}
              setCode={setCode}
              board={board}
              setBoard={setBoard}
              sim={sim}
              parts={parts}
              wires={wires}
            />
          )}

          {activeTab === 'charts' && (
            <ChartsMonitorView
              sim={sim}
              telemetry={telemetry}
              onToggleRun={handleToggleRun}
              onResetBuffer={() => setTelemetry([buildTelemetryPoint(sim)])}
            />
          )}

          {activeTab === 'calculator' && <EngineeringCalculatorView />}

          {activeTab === 'assistant' && (
            <AiAssistantView
              catalog={catalog}
              parts={parts}
              wires={wires}
              sim={sim}
              code={code}
            />
          )}

          {activeTab === 'reports' && (
            <ReportsProjectsView
              projectName={projectName}
              setProjectName={setProjectName}
              catalog={catalog}
              parts={parts}
              wires={wires}
              code={code}
              sim={sim}
              telemetry={telemetry}
              onSaveToLocal={handleSaveProjectLocal}
              onCreateNewProject={handleCreateNewProject}
              onLoadProjectBundle={handleLoadProjectBundle}
            />
          )}
        </main>
      </div>

      {/* Desktop Status Bar */}
      <footer className="statusbar no-print">
        <span className={sim.running ? 'status-ok' : 'status-warn'}>
          ● {sim.running ? 'SIMULATION ACTIVE' : 'SIMULATION PAUSED'}
        </span>
        <span>ESP32: {sim.esp32Status}</span>
        <span>Mode: {sim.mode}</span>
        <span>
          Đèn: {activeLampCount}/{sim.lampCount}
        </span>
        <span>
          P: {sim.loadPowerW.toFixed(2)}W · Pin: {sim.batterySocPct.toFixed(1)}%
        </span>
        <span>
          Sơ đồ: {parts.length} LK / {wires.length} dây
        </span>
        <span className="status-right">
          {theme === 'dark' ? 'Dark Lab' : 'Light Lab'} · Vietduino ESP32 + MKE-B03
        </span>
      </footer>
    </div>
  )
}

export default App
