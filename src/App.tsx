import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  Bot,
  Box,
  Building2,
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
  Wifi,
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
import { normalizeProjectWires } from './engine/wiring'
import { generateChrysanthemumCode, generateCodeFromCircuit } from './engine/codeGen'
import {
  applyIotStatusToSim,
  fetchIotStatus,
  normalizeDeviceBaseUrl,
  sendIotControl,
  sendIotRtcSync,
  type IotConnectionState,
  type IotControlPayload,
  type IotDeviceStatus,
  type IotRtcPayload,
} from './engine/iotClient'
import {
  DEFAULT_MQTT_BROKER_URL,
  DEFAULT_MQTT_DEVICE_ID,
  Esp32MqttClient,
} from './engine/mqttClient'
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
import { IotHardwareView } from './components/IotHardwareView'
import { GardenSimulationView } from './components/GardenSimulationView'
import { HardwareTwinView } from './components/HardwareTwinView'
import { ComponentLibraryView } from './components/ComponentLibraryView'
import { ThreeDWorkspace } from './components/ThreeDWorkspace'
import { CircuitWorkspace } from './components/CircuitWorkspace'
import { CodeEditorView } from './components/CodeEditorView'
import { ChartsMonitorView } from './components/ChartsMonitorView'
import { EngineeringCalculatorView } from './components/EngineeringCalculatorView'
import { AiAssistantView } from './components/AiAssistantView'
import { AiOffice3DView } from './components/aiOffice/AiOffice3DView'
import { ReportsProjectsView } from './components/ReportsProjectsView'

const STORAGE_KEY = 'pduav-lighting-project-v2'
const CUSTOM_LIB_KEY = 'pduav-custom-components-v2'
const IOT_HOST_KEY = 'pduav-iot-host-v1'
const IOT_TRANSPORT_KEY = 'pduav-iot-transport-v1'
const MQTT_BROKER_KEY = 'pduav-mqtt-broker-v1'
const MQTT_DEVICE_KEY = 'pduav-mqtt-device-v1'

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
      // Fallback to complete reference wiring
    }
    return buildPresetChrysanthemumCircuit(DEFAULT_HARDWARE_CATALOG, 'bh1750_relay').parts
  })

  const [wires, setWires] = useState<Wire[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as ProjectBundle
        if (Array.isArray(parsed.wires) && Array.isArray(parsed.parts) && parsed.parts.length > 0) {
          return normalizeProjectWires(catalog, parsed.parts, parsed.wires)
        }
      }
    } catch {
      // Fallback to complete reference wiring
    }
    const preset = buildPresetChrysanthemumCircuit(DEFAULT_HARDWARE_CATALOG, 'bh1750_relay')
    return normalizeProjectWires(DEFAULT_HARDWARE_CATALOG, preset.parts, preset.wires)
  })

  const [board, setBoard] = useState('Vietduino ESP32 (ESP-WROOM-32E)')
  const [code, setCode] = useState<string>(() => {
    const savedCode = localStorage.getItem('pduav-code')
    return savedCode || generateChrysanthemumCode(createInitialSimState())
  })

  // Live Wi-Fi / Remote MQTT IoT Hardware state
  const [iotTransport, setIotTransport] = useState<'lan' | 'mqtt'>(() => {
    const saved = localStorage.getItem(IOT_TRANSPORT_KEY)
    if (saved === 'mqtt' || saved === 'lan') return saved
    return typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'mqtt' : 'lan'
  })
  const [iotHost, setIotHost] = useState<string>(() => {
    return localStorage.getItem(IOT_HOST_KEY) || '192.168.4.1'
  })
  const [mqttBrokerUrl, setMqttBrokerUrl] = useState<string>(() => {
    return localStorage.getItem(MQTT_BROKER_KEY) || DEFAULT_MQTT_BROKER_URL
  })
  const [mqttDeviceId, setMqttDeviceId] = useState<string>(() => {
    return localStorage.getItem(MQTT_DEVICE_KEY) || DEFAULT_MQTT_DEVICE_ID
  })
  const [mqttPin, setMqttPin] = useState<string>('')
  const [mqttDeviceOnline, setMqttDeviceOnline] = useState<boolean>(false)
  const mqttClientRef = useRef<Esp32MqttClient | null>(null)

  const [iotState, setIotState] = useState<IotConnectionState>('disconnected')
  const [iotStatus, setIotStatus] = useState<IotDeviceStatus | null>(null)
  const [iotError, setIotError] = useState<string | null>(null)
  const [iotPollMs, setIotPollMs] = useState<number>(1000)
  const [iotLastSyncAt, setIotLastSyncAt] = useState<string | null>(null)
  const [iotBusyAction, setIotBusyAction] = useState<string | null>(null)
  const isIotConnected = iotState === 'connected'

  // Apply theme attribute
  useEffect(() => {
    localStorage.setItem('pduav-theme', theme)
  }, [theme])

  useEffect(() => {
    localStorage.setItem(IOT_HOST_KEY, iotHost)
  }, [iotHost])

  useEffect(() => {
    localStorage.setItem(IOT_TRANSPORT_KEY, iotTransport)
  }, [iotTransport])

  useEffect(() => {
    localStorage.setItem(MQTT_BROKER_KEY, mqttBrokerUrl)
  }, [mqttBrokerUrl])

  useEffect(() => {
    localStorage.setItem(MQTT_DEVICE_KEY, mqttDeviceId)
  }, [mqttDeviceId])

  useEffect(() => {
    return () => {
      mqttClientRef.current?.disconnect()
      mqttClientRef.current = null
    }
  }, [])

  const applyLiveStatus = useCallback((nextStatus: IotDeviceStatus) => {
    setIotStatus(nextStatus)
    setIotError(null)
    setIotLastSyncAt(new Date().toLocaleTimeString())
    setSim((prev) => {
      const merged = applyIotStatusToSim(prev, nextStatus)
      setTelemetry((hist) => [...hist.slice(-399), buildTelemetryPoint(merged)])
      return merged
    })
  }, [])

  const handleDisconnectIot = useCallback(() => {
    mqttClientRef.current?.disconnect()
    mqttClientRef.current = null
    setMqttDeviceOnline(false)
    setIotState('disconnected')
    setIotError(null)
    setIotBusyAction(null)
    setSim((prev) => ({
      ...prev,
      running: false,
      simTag: 'SIMULATION',
      esp32Status: 'PAUSED [SIM]',
    }))
    setSaveNotice('Đã ngắt kết nối ESP32 (về chế độ SIMULATION)')
  }, [])

  const handleChangeTransport = useCallback(
    (next: 'lan' | 'mqtt') => {
      if (next === iotTransport) return
      if (iotState !== 'disconnected') {
        handleDisconnectIot()
      }
      setIotTransport(next)
      setIotError(null)
    },
    [handleDisconnectIot, iotState, iotTransport],
  )

  const handleConnectIot = useCallback(async () => {
    if (iotTransport === 'mqtt') {
      mqttClientRef.current?.disconnect()
      mqttClientRef.current = null
      setMqttDeviceOnline(false)
      setIotState('connecting')
      setIotError(null)
      try {
        const client = new Esp32MqttClient(
          {
            brokerUrl: mqttBrokerUrl,
            deviceId: mqttDeviceId,
            devicePin: mqttPin,
          },
          {
            onBrokerConnected: () => {
              setIotState('connected')
              setSaveNotice(`Đã kết nối MQTT từ xa (${mqttDeviceId})`)
            },
            onDeviceStatus: (status) => {
              setMqttDeviceOnline(true)
              applyLiveStatus(status)
            },
            onDeviceOnlineChange: (online) => {
              setMqttDeviceOnline(online)
              if (!online) {
                setSim((prev) =>
                  prev.simTag === 'LIVE HARDWARE'
                    ? { ...prev, esp32Status: 'RECONNECTING [WI-FI]' }
                    : prev,
                )
              }
            },
            onError: (msg) => {
              setIotError(msg)
              setIotState((cur) => (cur === 'connecting' ? 'error' : cur))
            },
            onClose: () => {
              setMqttDeviceOnline(false)
              setIotState((cur) => (cur === 'error' ? 'error' : 'disconnected'))
            },
          },
        )
        mqttClientRef.current = client
        client.connect()
      } catch (err) {
        setIotState('error')
        setIotError(err instanceof Error ? err.message : 'Cấu hình MQTT không hợp lệ')
      }
      return
    }

    let baseUrl: string
    try {
      baseUrl = normalizeDeviceBaseUrl(iotHost)
    } catch (err) {
      setIotState('error')
      setIotError(err instanceof Error ? err.message : 'Địa chỉ IP không hợp lệ')
      return
    }

    setIotState('connecting')
    setIotError(null)
    try {
      const status = await fetchIotStatus(baseUrl)
      setIotState('connected')
      applyLiveStatus(status)
      setSaveNotice(`Đã kết nối ESP32 Wi-Fi (${status.ip || baseUrl})`)
    } catch (err) {
      setIotState('error')
      setIotError(err instanceof Error ? err.message : 'Không thể kết nối tới ESP32')
    }
  }, [applyLiveStatus, iotHost, iotTransport, mqttBrokerUrl, mqttDeviceId, mqttPin])

  const handleRefreshIotNow = useCallback(async () => {
    if (!isIotConnected || iotTransport !== 'lan') return
    setIotBusyAction('Đang đọc dữ liệu...')
    try {
      const status = await fetchIotStatus(iotHost)
      applyLiveStatus(status)
    } catch (err) {
      setIotError(err instanceof Error ? err.message : 'Lỗi đọc dữ liệu từ ESP32')
    } finally {
      setIotBusyAction(null)
    }
  }, [applyLiveStatus, iotHost, iotTransport, isIotConnected])

  const handleSendIotControl = useCallback(
    async (payload: IotControlPayload, label: string) => {
      if (!isIotConnected) return
      if (iotTransport === 'mqtt') {
        try {
          mqttClientRef.current?.publishControl(payload)
          setIotError(null)
          setSaveNotice(`[MQTT] ${label}`)
        } catch (err) {
          setIotError(err instanceof Error ? err.message : 'Không gửi được lệnh MQTT')
        }
        return
      }
      setIotBusyAction(label)
      setIotError(null)
      try {
        const status = await sendIotControl(iotHost, payload)
        applyLiveStatus(status)
        setSaveNotice(label)
      } catch (err) {
        setIotError(err instanceof Error ? err.message : 'Không gửi được lệnh tới ESP32')
      } finally {
        setIotBusyAction(null)
      }
    },
    [applyLiveStatus, iotHost, iotTransport, isIotConnected],
  )

  const handleSyncIotRtc = useCallback(
    async (payload: IotRtcPayload, label: string) => {
      if (!isIotConnected) return
      if (iotTransport === 'mqtt') {
        try {
          mqttClientRef.current?.publishRtcSync(payload)
          setIotError(null)
          setSaveNotice(`[MQTT] ${label}`)
        } catch (err) {
          setIotError(err instanceof Error ? err.message : 'Không gửi được lệnh đồng bộ RTC')
        }
        return
      }
      setIotBusyAction(label)
      setIotError(null)
      try {
        const status = await sendIotRtcSync(iotHost, payload)
        applyLiveStatus(status)
        setSaveNotice(label)
      } catch (err) {
        setIotError(err instanceof Error ? err.message : 'Không đồng bộ được giờ RTC')
      } finally {
        setIotBusyAction(null)
      }
    },
    [applyLiveStatus, iotHost, iotTransport, isIotConnected],
  )

  // Live Wi-Fi LAN telemetry polling loop (MQTT pushes realtime without polling)
  useEffect(() => {
    if (!isIotConnected || iotTransport !== 'lan') return
    let cancelled = false
    let inFlight = false

    const timer = window.setInterval(async () => {
      if (cancelled || inFlight) return
      inFlight = true
      try {
        const status = await fetchIotStatus(iotHost)
        if (!cancelled) {
          applyLiveStatus(status)
        }
      } catch (err) {
        if (!cancelled) {
          setIotError(
            err instanceof Error ? err.message : 'Mất tín hiệu tạm thời từ ESP32 (đang thử lại...)',
          )
          setSim((prev) =>
            prev.simTag === 'LIVE HARDWARE'
              ? { ...prev, esp32Status: 'RECONNECTING [WI-FI]' }
              : prev,
          )
        }
      } finally {
        inFlight = false
      }
    }, iotPollMs)

    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [applyLiveStatus, iotHost, iotPollMs, iotTransport, isIotConnected])

  // Simulation tick loop (paused automatically while LIVE Wi-Fi hardware is connected)
  useEffect(() => {
    if (!sim.running || isIotConnected) return
    const timer = window.setInterval(() => {
      setSim((prev) => {
        const next = advanceSimulationTick(prev, 1)
        setTelemetry((hist) => [...hist.slice(-399), buildTelemetryPoint(next)])
        return next
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [sim.running, isIotConnected])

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
    setWires(normalizeProjectWires(catalog, preset.parts, preset.wires))
    setSaveNotice('Đã nạp sơ đồ đấu nối hoàn thiện (ESP32 + I2C + Relay 2 LED + Keypad 4×4)')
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
      wires: normalizeProjectWires(catalog, parts, wires),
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
    setWires(
      normalizeProjectWires(
        [...DEFAULT_HARDWARE_CATALOG, ...(bundle.customComponents ?? [])],
        bundle.parts,
        bundle.wires,
      ),
    )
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
    { id: 'iot', label: 'IoT Wi-Fi', Icon: Wifi, badge: isIotConnected ? 'LIVE' : undefined },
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
    { id: 'ai_office', label: 'AI Office 3D', Icon: Building2 },
    { id: 'reports', label: 'Dự án & Báo cáo', Icon: FileBarChart },
  ]

  const activeLampCount = sim.lamps.filter((l) => l.isOn).length

  return (
    <div className={`app-shell theme-${theme}`}>
      {/* Desktop Title / Command Bar */}
      <header className="topbar no-print">
        <div className="brand">
          <div className="brand-icon">P</div>
          <strong>
            PDUAV <span>LAB</span>
          </strong>
        </div>

        <div className="project-name">
          <strong>{projectName}</strong>
          {saveNotice !== 'Chưa lưu' && <span className="save-status">● {saveNotice}</span>}
        </div>

        <div className="top-actions">
          <button
            className={isIotConnected ? 'iot-top-btn connected' : 'iot-top-btn'}
            onClick={() => setActiveTab('iot')}
            title="Kết nối & điều khiển mạch ESP32 thật qua Wi-Fi"
          >
            <Wifi size={13} />
            {isIotConnected ? 'Wi-Fi LIVE' : 'IoT Wi-Fi'}
          </button>

          <select
            aria-label="Cấu hình phần cứng"
            value={sim.hardwareProfile}
            onChange={(e) => handleChangeProfile(e.target.value as HardwareProfile)}
          >
            <option value="bh1750_relay">BH1750 + Relay 5V + 2 LED</option>
            <option value="hybrid">Hỗn hợp (Relay + LED)</option>
          </select>

          <button className={sim.running ? 'btn-warn' : 'primary-btn'} onClick={handleToggleRun}>
            {sim.running ? <Pause size={13} /> : <Play size={13} />}
            {sim.running ? 'Pause' : 'Start'}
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
            {!sidebarCollapsed && <span>ĐIỀU HƯỚNG</span>}
            <button
              className="collapse-btn"
              onClick={() => setSidebarCollapsed((c) => !c)}
              title={sidebarCollapsed ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên'}
            >
              {sidebarCollapsed ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}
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
                <Icon size={16} />
                {!sidebarCollapsed && <span className="nav-label">{label}</span>}
                {!sidebarCollapsed && badge && <span className="nav-badge">{badge}</span>}
              </button>
            ))}
          </div>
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
              onOpenIot={() => setActiveTab('iot')}
            />
          )}

          {activeTab === 'iot' && (
            <IotHardwareView
              transport={iotTransport}
              onChangeTransport={handleChangeTransport}
              host={iotHost}
              onChangeHost={setIotHost}
              mqttBrokerUrl={mqttBrokerUrl}
              onChangeMqttBrokerUrl={setMqttBrokerUrl}
              mqttDeviceId={mqttDeviceId}
              onChangeMqttDeviceId={setMqttDeviceId}
              mqttPin={mqttPin}
              onChangeMqttPin={setMqttPin}
              mqttDeviceOnline={mqttDeviceOnline}
              connectionState={iotState}
              status={iotStatus}
              telemetry={telemetry}
              error={iotError}
              pollMs={iotPollMs}
              onChangePollMs={setIotPollMs}
              lastSyncAt={iotLastSyncAt}
              busyAction={iotBusyAction}
              onConnect={handleConnectIot}
              onDisconnect={handleDisconnectIot}
              onRefreshNow={handleRefreshIotNow}
              onSendControl={handleSendIotControl}
              onSyncRtc={handleSyncIotRtc}
              onOpenFirmwareInEditor={(fwCode) => {
                setCode(fwCode)
                setActiveTab('code')
                setSaveNotice('Đã nạp Firmware ESP32 Wi-Fi / MQTT vào trình soạn thảo')
              }}
            />
          )}

          {activeTab === 'simulation' && (
            <GardenSimulationView
              sim={sim}
              onUpdateSim={updateSim}
              onToggleRun={handleToggleRun}
              onSetMode={handleSetMode}
              onChangeLampCount={handleChangeLampCount}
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
              projectName={projectName}
              catalog={catalog}
              parts={parts}
              setParts={setParts}
              wires={wires}
              setWires={setWires}
              onNewProject={handleCreateNewProject}
              onSaveProject={handleSaveProjectLocal}
              onLoadProjectBundle={handleLoadProjectBundle}
              onLoadPreset={handleLoadPresetCircuit}
              onToggleRun={handleToggleRun}
              onGenerateCodeFromCircuit={() => {
                setCode(generateCodeFromCircuit(parts, wires, sim))
                setActiveTab('code')
              }}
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

          {activeTab === 'ai_office' && (
            <AiOffice3DView
              catalog={catalog}
              parts={parts}
              wires={wires}
              sim={sim}
              code={code}
              onApplyApprovedCircuit={(nextParts, nextWires, summary) => {
                setParts(nextParts)
                setWires(normalizeProjectWires(catalog, nextParts, nextWires))
                setSaveNotice(summary)
              }}
              onApplyApprovedCode={(nextCode) => {
                setCode(nextCode)
                setSaveNotice('Đã áp dụng code ESP32 từ AI Office')
              }}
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
        <span className={isIotConnected || sim.running ? 'status-ok' : 'status-warn'}>
          ● {isIotConnected ? 'LIVE WI-FI' : sim.running ? 'SIM ACTIVE' : 'SIM PAUSED'}
        </span>
        <span>
          RTC {String(sim.hour).padStart(2, '0')}:{String(sim.minute).padStart(2, '0')}:
          {String(sim.second).padStart(2, '0')}
        </span>
        {isIotConnected ? (
          <>
            <span>BH1: {sim.sensor1Lux.toFixed(1)} lx</span>
            <span>BH2: {sim.sensor2Lux.toFixed(1)} lx</span>
            <span>Relay: {iotStatus?.relayOn ? 'BẬT' : 'TẮT'}</span>
            <span>{iotStatus?.mode ?? sim.mode}</span>
            <span>IP: {iotStatus?.ip || iotHost}</span>
          </>
        ) : (
          <>
            <span>{sim.ambientLux.toFixed(1)} lx</span>
            <span>{sim.mode}</span>
            <span>
              Đèn {activeLampCount}/{sim.lampCount}
            </span>
            <span>
              {sim.loadPowerW.toFixed(2)}W · Pin {sim.batterySocPct.toFixed(0)}%
            </span>
          </>
        )}
        <span className="status-right">
          {parts.length} LK · {wires.length} dây
        </span>
      </footer>
    </div>
  )
}

export default App
