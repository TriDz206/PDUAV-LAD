import { useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Cpu,
  GitBranch,
  ListTodo,
  Pause,
  Play,
  Plug,
  PlugZap,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react'
import type { AutoCircuitDesignResult } from '../../engine/autoWiringEngine'
import {
  OFFICE_STATUS_COLOR,
  OFFICE_STATUS_LABEL,
  getAiderUiStatusLabel,
  type AgentCapability,
  type OfficeRoleId,
  type OrchestratorTask,
  type TaskPriority,
} from '../../engine/aiOffice'
import { AiOffice3DScene } from '../../engine/aiOffice/officeScene3D'
import type {
  HardwareComponent,
  PlacedPart,
  SimulationState,
  Wire,
} from '../../types/lab'
import { useAiOfficeRuntime } from './useAiOfficeRuntime'
import { WorkflowTeamPanel } from './WorkflowTeamPanel'
import './aiOffice3D.css'

interface AiOffice3DViewProps {
  catalog: HardwareComponent[]
  parts: PlacedPart[]
  wires: Wire[]
  sim: SimulationState
  code: string
  onApplyApprovedCircuit: (parts: PlacedPart[], wires: Wire[], summary: string) => void
  onApplyApprovedCode: (code: string) => void
}

type InspectorTab = 'team' | 'agent' | 'tasks' | 'events'

const CAPABILITY_LABEL: Record<AgentCapability, string> = {
  'circuit.plan': 'Lập kế hoạch mạch (Planner)',
  'circuit.autowire': 'Tự động lập mạch + đấu dây + ERC',
  'circuit.erc': 'Kiểm tra ERC trên sơ đồ hiện tại',
  'firmware.codegen': 'Sinh firmware ESP32 từ sơ đồ hiện tại',
  'firmware.validate': 'Kiểm tra tĩnh code ESP32 hiện tại',
  'analysis.read_only': 'Phân tích READ-ONLY qua CLI thật',
  'coding.read_only': 'Coding đề xuất patch (READ-ONLY)',
  'coding.approved_edit': 'Chỉnh sửa code có phê duyệt (ApprovalGate)',
  'frontend.read_only': 'Frontend React/UI/CSS (READ-ONLY)',
  'refactor.read_only': 'Refactor kiến trúc mã nguồn (READ-ONLY)',
  'review.read_only': 'Code Review & kiểm tra lỗi (READ-ONLY)',
}

export function AiOffice3DView({
  catalog,
  parts,
  wires,
  sim,
  code,
  onApplyApprovedCircuit,
  onApplyApprovedCode,
}: AiOffice3DViewProps) {
  const runtime = useAiOfficeRuntime()
  const mountRef = useRef<HTMLDivElement | null>(null)
  const sceneRef = useRef<AiOffice3DScene | null>(null)
  const dragRef = useRef({
    active: false,
    moved: false,
    pan: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
  })

  const [selectedRoleId, setSelectedRoleId] = useState<OfficeRoleId>('electronics')
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('agent')
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)

  const [bridgeUrlInput, setBridgeUrlInput] = useState(runtime.bridgeUrl)
  const [bridgeTokenInput, setBridgeTokenInput] = useState(runtime.bridgeToken)

  // Form giao nhiệm vụ thật
  const [selectedCapability, setSelectedCapability] = useState<AgentCapability>('circuit.autowire')
  const [taskTitle, setTaskTitle] = useState('')
  const [promptInput, setPromptInput] = useState('Mạch ESP32 đọc cảm biến ánh sáng BH1750')
  const [selectedModel, setSelectedModel] = useState('opencode/deepseek-v4.1-flash-free')
  const [workingSubdir, setWorkingSubdir] = useState('')
  const [aiderTargetFilesInput, setAiderTargetFilesInput] = useState('')
  const [aiderAllowPaid, setAiderAllowPaid] = useState(false)
  const [verifyingAider, setVerifyingAider] = useState(false)
  const [aiderVerifyNotice, setAiderVerifyNotice] = useState<string | null>(null)
  const [priority, setPriority] = useState<TaskPriority>('normal')
  const [dependsOnId, setDependsOnId] = useState('')
  const [requireApproval, setRequireApproval] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [appliedNotice, setAppliedNotice] = useState<string | null>(null)

  const selectedStation = useMemo(
    () =>
      runtime.workstations.find((w) => w.role.roleId === selectedRoleId) ??
      runtime.workstations[0],
    [runtime.workstations, selectedRoleId],
  )

  const selectedTask: OrchestratorTask | null = useMemo(() => {
    if (!selectedTaskId) return runtime.tasks[0] ?? null
    return runtime.tasks.find((t) => t.id === selectedTaskId) ?? runtime.tasks[0] ?? null
  }, [runtime.tasks, selectedTaskId])

  // Khởi tạo Three.js scene đúng 1 lần, dọn sạch khi unmount
  useEffect(() => {
    const container = mountRef.current
    if (!container) return

    const officeScene = new AiOffice3DScene(container)
    sceneRef.current = officeScene

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      officeScene.resize(entry.contentRect.width, entry.contentRect.height)
    })
    resizeObserver.observe(container)

    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      officeScene.zoomBy(event.deltaY)
    }
    container.addEventListener('wheel', onWheel, { passive: false })

    return () => {
      container.removeEventListener('wheel', onWheel)
      resizeObserver.disconnect()
      officeScene.dispose()
      sceneRef.current = null
    }
  }, [])

  // Đồng bộ trạng thái thật của 8 bàn làm việc vào scene 3D (không animation giả)
  useEffect(() => {
    sceneRef.current?.syncWorkstations(runtime.workstations, selectedRoleId)
  }, [runtime.workstations, selectedRoleId])

  const handleSelectRole = (roleId: OfficeRoleId, focusCamera = false) => {
    setSelectedRoleId(roleId)
    setFormError(null)
    setAppliedNotice(null)
    const station = runtime.workstations.find((w) => w.role.roleId === roleId)
    if (station && station.capabilities.length > 0) {
      setSelectedCapability(station.capabilities[0])
      if (station.agent?.defaultModel) {
        setSelectedModel(station.agent.defaultModel)
      } else if (station.agent?.provider === 'qwen' || station.agent?.provider === 'aider') {
        setSelectedModel('')
      }
      if (station.agent?.provider === 'opencode') {
        setPromptInput('Đọc src/components/aiOffice và đề xuất tối ưu frontend/refactor (chỉ đọc).')
      } else if (station.agent?.provider === 'qwen') {
        setPromptInput('Đọc src/engine/aiOffice và review chất lượng mã nguồn (READ-ONLY, không sửa file).')
      } else if (station.agent?.provider === 'aider') {
        setPromptInput('Phân tích cấu trúc src/engine/aiOffice ở chế độ ask READ-ONLY (không sửa file).')
      } else if (station.runtimeTag === 'EXTERNAL_CLI') {
        setPromptInput('Đọc kiến trúc src/engine/aiOffice và tóm tắt các điểm bảo mật chính.')
      } else if (station.capabilities[0] === 'circuit.autowire' || station.capabilities[0] === 'circuit.plan') {
        setPromptInput('Mạch ESP32 đọc cảm biến ánh sáng BH1750')
      }
    }
    if (focusCamera) {
      sceneRef.current?.focusRole(roleId)
    }
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    dragRef.current = {
      active: true,
      moved: false,
      pan: event.button === 2 || event.shiftKey,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
    }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // ignore synthetic pointer
    }
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag.active) return
    const dx = event.clientX - drag.lastX
    const dy = event.clientY - drag.lastY
    drag.lastX = event.clientX
    drag.lastY = event.clientY

    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 5) {
      drag.moved = true
    }

    if (drag.pan) {
      sceneRef.current?.panBy(dx, dy)
    } else {
      sceneRef.current?.orbitBy(dx, dy)
    }
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    drag.active = false
    if (!drag.moved && event.button === 0) {
      const picked = sceneRef.current?.pickRoleAtClientPoint(event.clientX, event.clientY)
      if (picked) {
        handleSelectRole(picked, false)
        setInspectorTab('agent')
      }
    }
  }

  const handleSubmitTask = (event: React.FormEvent) => {
    event.preventDefault()
    setFormError(null)
    setAppliedNotice(null)

    if (!selectedStation.agent) {
      setFormError('Vai trò này chưa có Runtime Agent gắn kết. Không thể chạy tác vụ giả.')
      return
    }

    const cap = selectedStation.capabilities.includes(selectedCapability)
      ? selectedCapability
      : selectedStation.capabilities[0]
    if (!cap) {
      setFormError('Agent không có capability khả dụng.')
      return
    }

    let payload: Record<string, unknown>
    let defaultTitle: string

    if (cap === 'circuit.plan' || cap === 'circuit.autowire') {
      if (!promptInput.trim()) {
        setFormError('Hãy nhập yêu cầu mạch điện bằng tiếng Việt.')
        return
      }
      payload = { request: promptInput.trim(), catalog }
      defaultTitle = `${cap === 'circuit.autowire' ? 'Auto-Wire' : 'Plan'}: ${promptInput.trim().slice(0, 42)}`
    } else if (cap === 'circuit.erc') {
      payload = { catalog, parts, wires }
      defaultTitle = `Kiểm tra ERC (${parts.length} LK · ${wires.length} dây)`
    } else if (cap === 'firmware.codegen') {
      payload = { parts, wires, sim }
      defaultTitle = `Sinh firmware ESP32 (${parts.length} LK)`
    } else if (cap === 'firmware.validate') {
      payload = { parts, wires, sim, code }
      defaultTitle = `Kiểm tra tĩnh ESP32 (${code.split('\n').length} dòng)`
    } else {
      if (!promptInput.trim()) {
        setFormError('Hãy nhập yêu cầu phân tích READ-ONLY cho CLI.')
        return
      }
      payload = {
        prompt: promptInput.trim(),
        workingSubdir: workingSubdir.trim() || undefined,
        ...(selectedStation.agent.provider === 'opencode'
          ? { model: selectedModel, allowPaidModel: false }
          : selectedStation.agent.provider === 'qwen'
            ? {
                ...(selectedModel.trim() ? { model: selectedModel.trim() } : {}),
                ...(selectedStation.agent.authStatus === 'free_tier_only'
                  ? { authType: 'qwen-oauth' }
                  : {}),
                allowPaidModel: false,
              }
            : selectedStation.agent.provider === 'aider'
              ? {
                  ...(selectedModel.trim() ? { model: selectedModel.trim() } : {}),
                  allowPaidModel:
                    selectedStation.agent.modelSource === 'api_model' && aiderAllowPaid,
                }
              : {}),
      }
      defaultTitle = `[${selectedStation.agent.provider?.toUpperCase()}] ${promptInput.trim().slice(0, 42)}`
    }

    const isAiderApprovedEdit =
      selectedStation.agent.provider === 'aider' && cap === 'coding.approved_edit'
    const parsedAiderTargets = aiderTargetFilesInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)

    if (isAiderApprovedEdit && parsedAiderTargets.length === 0) {
      setFormError(
        'Chế độ chỉnh sửa Aider bắt buộc phải khai báo ít nhất 1 file mục tiêu trong workspace (vd: src/utils/demo.ts).',
      )
      return
    }

    const canRequestApproval =
      selectedStation.runtimeTag === 'LOCAL_ENGINE' ||
      selectedStation.agent.provider === 'qwen' ||
      selectedStation.agent.provider === 'aider'
    const approvalEnabled = isAiderApprovedEdit || (canRequestApproval && requireApproval)

    try {
      const created = runtime.submitTask({
        title: taskTitle.trim() || defaultTitle,
        capability: cap,
        preferredAgentId: selectedStation.agent.id,
        priority,
        dependsOn: dependsOnId ? [dependsOnId] : [],
        userInitiated: true,
        requiresWriteApproval: approvalEnabled,
        approvalAction: isAiderApprovedEdit
          ? 'file_write'
          : selectedStation.agent.provider === 'qwen' || selectedStation.agent.provider === 'aider'
            ? 'cli_execute'
            : 'circuit_apply',
        approvalSummary: isAiderApprovedEdit
          ? `Xác nhận cho Aider chỉnh sửa file (${parsedAiderTargets.join(', ')})`
          : `Xác nhận chạy "${taskTitle.trim() || defaultTitle}" trên ${selectedStation.role.title}`,
        targetPaths: isAiderApprovedEdit
          ? parsedAiderTargets
          : approvalEnabled && selectedStation.runtimeTag === 'LOCAL_ENGINE'
            ? ['src/workspace/circuit.json']
            : [],
        payload,
      })
      setSelectedTaskId(created.id)
      setTaskTitle('')
      setInspectorTab('tasks')
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    }
  }

  const bridgeConnected = Boolean(runtime.bridgeHealth?.healthy && runtime.bridgeHealth?.reachable)
  const localReadyCount = runtime.workstations.filter(
    (w) => w.runtimeTag === 'LOCAL_ENGINE' && w.visualStatus !== 'paused' && w.visualStatus !== 'unavailable',
  ).length
  const cliTotalCount = runtime.workstations.filter((w) => w.runtimeTag === 'EXTERNAL_CLI').length
  const cliReadyCount = runtime.workstations.filter(
    (w) => w.runtimeTag === 'EXTERNAL_CLI' && w.visualStatus !== 'disconnected' && w.visualStatus !== 'unavailable',
  ).length
  const pendingApprovalCount = runtime.approvals.filter((a) => a.status === 'pending').length

  const activeCap =
    selectedStation.capabilities.includes(selectedCapability)
      ? selectedCapability
      : selectedStation.capabilities[0]

  return (
    <div className="aio-root">
      {/* Top Bridge & Real Runtime Control Bar */}
      <div className="aio-topbar eng-panel">
        <div className="aio-bridge-group">
          <span
            className={`aio-pill ${bridgeConnected ? 'ok' : 'disconnected'}`}
            title={runtime.bridgeHealth?.error || 'Trạng thái kết nối thực tế tới Local Runtime Bridge'}
          >
            {bridgeConnected ? <PlugZap size={13} /> : <Plug size={13} />}
            {bridgeConnected ? 'BRIDGE CONNECTED · READ-ONLY' : 'BRIDGE DISCONNECTED'}
          </span>

          <input
            className="aio-input mono"
            value={bridgeUrlInput}
            onChange={(e) => setBridgeUrlInput(e.target.value)}
            placeholder="http://127.0.0.1:8787"
            aria-label="Local Runtime Bridge URL"
            style={{ width: 172 }}
          />
          <input
            className="aio-input mono"
            type="password"
            value={bridgeTokenInput}
            onChange={(e) => setBridgeTokenInput(e.target.value)}
            placeholder="X-PDUAV-Bridge-Token"
            aria-label="Bridge token"
            style={{ width: 170 }}
          />
          <button
            type="button"
            className="btn-primary"
            disabled={runtime.checkingBridge}
            onClick={() => void runtime.connectBridge(bridgeUrlInput, bridgeTokenInput)}
          >
            <RefreshCw size={13} /> {runtime.checkingBridge ? 'Đang kiểm tra...' : 'Kết nối'}
          </button>
          {bridgeConnected && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => void runtime.disconnectBridge()}
            >
              Ngắt
            </button>
          )}
        </div>

        <div className="aio-summary-stats">
          <span className="aio-stat" title="Local Engineering Workers (chạy trong trình duyệt)">
            <Cpu size={12} /> LOCAL: {localReadyCount}/3
          </span>
          <span
            className={`aio-stat ${cliReadyCount > 0 ? 'ok' : ''}`}
            title="External CLI Agents đã xác minh qua Bridge (agy/claude/gemini/opencode/qwen/aider)"
          >
            <Terminal size={12} /> CLI: {cliReadyCount}/{cliTotalCount}
          </span>
          <span className="aio-stat">
            <ListTodo size={12} /> Tasks: {runtime.tasks.length}
          </span>
          {pendingApprovalCount > 0 && (
            <span className="aio-stat warn">
              <ShieldAlert size={12} /> Chờ duyệt: {pendingApprovalCount}
            </span>
          )}
          <button
            type="button"
            className="btn-secondary"
            onClick={() => sceneRef.current?.resetCamera()}
            title="Đưa góc camera 3D về mặc định"
          >
            <RotateCcw size={13} /> Reset 3D
          </button>
        </div>
      </div>

      {runtime.bridgeHealth && !runtime.bridgeHealth.healthy && runtime.bridgeHealth.error && (
        <div className="aio-bridge-alert">
          <AlertCircle size={13} />
          <span>{runtime.bridgeHealth.error}</span>
        </div>
      )}

      {/* Main Split: 3D Office Viewport + Engineering Inspector */}
      <div className="aio-main">
        <div className="aio-stage-col">
          {/* 8 Workstation Quick Focus Bar */}
          <div className="aio-role-strip">
            {runtime.workstations.map((ws) => (
              <button
                key={ws.role.roleId}
                type="button"
                className={`aio-role-chip ${ws.role.roleId === selectedRoleId ? 'active' : ''}`}
                onClick={() => {
                  handleSelectRole(ws.role.roleId, true)
                  setInspectorTab('agent')
                }}
                title={`${ws.role.title} · ${ws.runtimeTag} · ${OFFICE_STATUS_LABEL[ws.visualStatus]}`}
              >
                <span
                  className="aio-dot"
                  style={{ background: OFFICE_STATUS_COLOR[ws.visualStatus] }}
                />
                <span>{ws.role.title}</span>
                <small className={`aio-tag tag-${ws.runtimeTag.toLowerCase()}`}>
                  {ws.runtimeTag === 'LOCAL_ENGINE'
                    ? 'LOCAL'
                    : ws.runtimeTag === 'EXTERNAL_CLI'
                      ? ws.agent?.provider?.toUpperCase() || 'CLI'
                      : 'N/A'}
                </small>
              </button>
            ))}
          </div>

          {/* Interactive 3D Viewport */}
          <div
            ref={mountRef}
            className="aio-viewport eng-panel"
            onContextMenu={(e) => e.preventDefault()}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
          />
        </div>

        {/* Right Control & Monitoring Panel */}
        <aside className="aio-inspector eng-panel">
          <div className="segmented-control aio-tabs aio-tabs-4" role="tablist">
            <button
              type="button"
              className={inspectorTab === 'team' ? 'active' : ''}
              onClick={() => setInspectorTab('team')}
            >
              <GitBranch size={12} /> Team
            </button>
            <button
              type="button"
              className={inspectorTab === 'agent' ? 'active' : ''}
              onClick={() => setInspectorTab('agent')}
            >
              <Cpu size={12} /> Agent
            </button>
            <button
              type="button"
              className={inspectorTab === 'tasks' ? 'active' : ''}
              onClick={() => setInspectorTab('tasks')}
            >
              <ListTodo size={12} /> Tasks ({runtime.tasks.length})
            </button>
            <button
              type="button"
              className={inspectorTab === 'events' ? 'active' : ''}
              onClick={() => setInspectorTab('events')}
            >
              <Activity size={12} /> Log
            </button>
          </div>

          {inspectorTab === 'team' && (
            <WorkflowTeamPanel
              workflows={runtime.workflows}
              catalog={catalog}
              parts={parts}
              wires={wires}
              sim={sim}
              onLaunchWorkflow={runtime.launchWorkflow}
              onApproveGate={runtime.approveWorkflowGate}
              onRejectGate={runtime.rejectWorkflowGate}
              onResumeWorkflow={runtime.resumeWorkflow}
              onCancelWorkflow={runtime.cancelWorkflow}
              onApplyApprovedCircuit={onApplyApprovedCircuit}
              onApplyApprovedCode={onApplyApprovedCode}
            />
          )}

          {/* TAB 1: AGENT INSPECTOR & REAL TASK DISPATCH */}
          {inspectorTab === 'agent' && (
            <div className="aio-panel-scroll">
              <div className="aio-agent-head">
                <div>
                  <h3>{selectedStation.role.title}</h3>
                  <div className="aio-badges">
                    <span className={`aio-tag tag-${selectedStation.runtimeTag.toLowerCase()}`}>
                      {selectedStation.runtimeTag}
                    </span>
                    <span
                      className="aio-status-badge"
                      style={{
                        borderColor: OFFICE_STATUS_COLOR[selectedStation.visualStatus],
                        color: OFFICE_STATUS_COLOR[selectedStation.visualStatus],
                      }}
                    >
                      {selectedStation.agent?.provider === 'aider'
                        ? getAiderUiStatusLabel(selectedStation)
                        : OFFICE_STATUS_LABEL[selectedStation.visualStatus]}
                    </span>
                    {selectedStation.agent?.readOnlyEnforced && (
                      <span className="aio-tag tag-readonly">READ-ONLY</span>
                    )}
                  </div>
                </div>
                {selectedStation.agent &&
                  selectedStation.visualStatus !== 'disconnected' &&
                  selectedStation.visualStatus !== 'unavailable' && (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() =>
                        selectedStation.agent?.status === 'paused'
                          ? runtime.resumeAgent(selectedStation.agent.id)
                          : runtime.pauseAgent(selectedStation.agent!.id)
                      }
                    >
                      {selectedStation.agent.status === 'paused' ? (
                        <>
                          <Play size={12} /> Tiếp tục
                        </>
                      ) : (
                        <>
                          <Pause size={12} /> Tạm dừng
                        </>
                      )}
                    </button>
                  )}
              </div>

              <p className="aio-desc">{selectedStation.role.description}</p>
              <div className="aio-kv">
                <span>Trạng thái thật</span>
                <strong>{selectedStation.statusReason}</strong>
              </div>
              {selectedStation.agent && (
                <>
                  <div className="aio-kv">
                    <span>Registry ID</span>
                    <strong className="mono">{selectedStation.agent.id}</strong>
                  </div>
                  {selectedStation.agent.binaryPath && (
                    <div className="aio-kv">
                      <span>CLI Binary</span>
                      <strong className="mono">{selectedStation.agent.version || selectedStation.agent.binaryPath}</strong>
                    </div>
                  )}
                  {selectedStation.runtimeTag === 'EXTERNAL_CLI' && (
                    <div className="aio-kv">
                      <span>Xác thực CLI</span>
                      <strong className="mono">{selectedStation.agent.authStatus}</strong>
                    </div>
                  )}
                  {selectedStation.agent.provider === 'opencode' &&
                    selectedStation.agent.freeModels &&
                    selectedStation.agent.freeModels.length > 0 && (
                      <div className="aio-kv">
                        <span>Model miễn phí</span>
                        <strong className="mono">
                          {selectedStation.agent.freeModels.length} (*-free · 0 billing)
                        </strong>
                      </div>
                    )}
                  {selectedStation.agent.provider === 'qwen' && (
                    <div className="aio-kv">
                      <span>Cấu hình Qwen</span>
                      <strong className="mono">
                        {selectedStation.agent.authenticatedProviders &&
                        selectedStation.agent.authenticatedProviders.length > 0
                          ? `${selectedStation.agent.authenticatedProviders.join(', ')}${selectedStation.agent.defaultModel ? ` · ${selectedStation.agent.defaultModel}` : ''}`
                          : 'Chưa xác thực (0 model · 0 billing)'}
                      </strong>
                    </div>
                  )}
                  {selectedStation.agent.provider === 'aider' && (
                    <>
                      <div className="aio-kv">
                        <span>Trạng thái Aider</span>
                        <strong className="mono">{getAiderUiStatusLabel(selectedStation)}</strong>
                      </div>
                      <div className="aio-kv">
                        <span>Nguồn Model</span>
                        <strong className="mono">
                          {selectedStation.agent.modelSource === 'local_model'
                            ? 'Local Ollama'
                            : selectedStation.agent.modelSource === 'api_model'
                              ? `API Provider (${selectedStation.agent.authenticatedProviders?.join(', ') || 'configured'})`
                              : selectedStation.agent.modelSource === 'model_unavailable'
                                ? 'Model Missing'
                                : 'Auth Required'}
                        </strong>
                      </div>
                      <div className="aio-kv">
                        <span>Model đang dùng</span>
                        <strong className="mono">
                          {selectedStation.agent.defaultModel || 'Chưa có model'}
                        </strong>
                      </div>
                      {(selectedStation.agent.readinessState === 'installed' ||
                        selectedStation.agent.readinessState === 'failed' ||
                        selectedStation.agent.readinessState === 'ready') &&
                        bridgeConnected && (
                          <div className="aio-kv">
                            <span>Xác minh LLM thật</span>
                            <button
                              type="button"
                              className="btn-secondary"
                              disabled={verifyingAider}
                              onClick={async () => {
                                setVerifyingAider(true)
                                setAiderVerifyNotice(null)
                                const res = await runtime.verifyAiderLlm({
                                  model:
                                    selectedModel.trim() || selectedStation.agent?.defaultModel,
                                  allowPaidModel:
                                    selectedStation.agent?.modelSource === 'api_model' &&
                                    aiderAllowPaid,
                                })
                                setVerifyingAider(false)
                                setAiderVerifyNotice(
                                  res.ok
                                    ? `READY (${res.model}) · LLM thật phản hồi trong ${res.durationMs ?? 0}ms.`
                                    : `Xác minh thất bại: ${res.error || 'unknown error'}`,
                                )
                              }}
                            >
                              <RefreshCw size={12} />{' '}
                              {verifyingAider ? 'Đang gọi LLM...' : 'Xác minh LLM thật'}
                            </button>
                          </div>
                        )}
                      {aiderVerifyNotice && (
                        <div className="aio-kv">
                          <span>Kết quả xác minh</span>
                          <strong className="mono">{aiderVerifyNotice}</strong>
                        </div>
                      )}
                      {(selectedStation.agent.authStatus === 'auth_required' ||
                        selectedStation.agent.authStatus === 'model_unavailable') && (
                        <div className="aio-error-box" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                          <strong>Hướng dẫn cấu hình Aider (không lưu API key ở frontend)</strong>
                          <span>
                            {selectedStation.agent.setupHint ||
                              'Cài Ollama cục bộ (aider.chat/docs/llms/ollama.html) hoặc đặt API key trong ~/.aider.conf.yml / shell chạy Bridge.'}
                          </span>
                          <code className="mono" style={{ fontSize: 11 }}>
                            ollama pull qwen2.5-coder:7b &amp;&amp; export OLLAMA_API_BASE=http://127.0.0.1:11434 AIDER_MODEL=ollama_chat/qwen2.5-coder:7b
                          </code>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}

              {/* Real metrics (never fabricated) */}
              <div className="aio-metrics-row mono">
                <span>OK: {selectedStation.metrics.completedTasks}</span>
                <span>ERR: {selectedStation.metrics.failedTasks}</span>
                <span>CAN: {selectedStation.metrics.cancelledTasks}</span>
                <span>{selectedStation.metrics.totalDurationMs} ms</span>
              </div>

              {selectedStation.lastError && (
                <div className="aio-error-box">
                  <AlertCircle size={13} />
                  <span>{selectedStation.lastError}</span>
                </div>
              )}

              {/* Capabilities */}
              <div className="aio-block">
                <h4>Năng lực đăng ký</h4>
                {selectedStation.capabilities.length === 0 ? (
                  <p className="aio-muted">Không có capability (chưa gắn Runtime Adapter).</p>
                ) : (
                  <div className="aio-cap-list">
                    {selectedStation.capabilities.map((cap) => (
                      <span key={cap} className="aio-cap-pill mono">
                        {cap}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Dispatch Form */}
              {selectedStation.agent && selectedStation.capabilities.length > 0 && (
                <form className="aio-block aio-dispatch-form" onSubmit={handleSubmitTask}>
                  <h4>Giao nhiệm vụ thật</h4>
                  <label>
                    Capability
                    <select
                      value={activeCap}
                      onChange={(e) => setSelectedCapability(e.target.value as AgentCapability)}
                    >
                      {selectedStation.capabilities.map((cap) => (
                        <option key={cap} value={cap}>
                          {CAPABILITY_LABEL[cap]}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label>
                    Tiêu đề (tùy chọn)
                    <input
                      value={taskTitle}
                      onChange={(e) => setTaskTitle(e.target.value)}
                      placeholder="Để trống để tự tạo theo nhiệm vụ"
                    />
                  </label>

                  {(activeCap === 'circuit.plan' ||
                    activeCap === 'circuit.autowire' ||
                    activeCap === 'coding.approved_edit' ||
                    activeCap.endsWith('.read_only')) && (
                    <label>
                      {activeCap === 'coding.approved_edit'
                        ? 'Yêu cầu chỉnh sửa code (chỉ chạy sau khi duyệt ApprovalGate)'
                        : activeCap.endsWith('.read_only')
                          ? 'Prompt READ-ONLY (không tự ghi file)'
                          : 'Yêu cầu mạch điện (tiếng Việt)'}
                      <textarea
                        rows={3}
                        value={promptInput}
                        onChange={(e) => setPromptInput(e.target.value)}
                      />
                    </label>
                  )}

                  {selectedStation.agent.provider === 'opencode' && (
                    <label>
                      Model OpenCode (chỉ chọn *-free, chống billing)
                      <select
                        value={selectedModel}
                        onChange={(e) => setSelectedModel(e.target.value)}
                      >
                        {(selectedStation.agent.freeModels &&
                        selectedStation.agent.freeModels.length > 0
                          ? selectedStation.agent.freeModels
                          : ['opencode/deepseek-v4.1-flash-free']
                        ).map((model) => (
                          <option key={model} value={model}>
                            {model}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  {selectedStation.agent.provider === 'qwen' &&
                    selectedStation.agent.freeModels &&
                    selectedStation.agent.freeModels.length > 0 && (
                      <label>
                        Model Qwen Code (qwen-oauth free-tier, chống billing)
                        <select
                          value={selectedModel || selectedStation.agent.defaultModel || ''}
                          onChange={(e) => setSelectedModel(e.target.value)}
                        >
                          {selectedStation.agent.freeModels.map((model) => (
                            <option key={model} value={model}>
                              {model}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                  {selectedStation.agent.provider === 'aider' &&
                    selectedStation.agent.availableModels &&
                    selectedStation.agent.availableModels.length > 0 && (
                      <label>
                        Model Aider ({selectedStation.agent.modelSource === 'local_model' ? 'Local Ollama' : 'Configured'})
                        <select
                          value={selectedModel || selectedStation.agent.defaultModel || ''}
                          onChange={(e) => setSelectedModel(e.target.value)}
                        >
                          {selectedStation.agent.availableModels.map((model) => (
                            <option key={model} value={model}>
                              {model}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                  {selectedStation.agent.provider === 'aider' &&
                    activeCap === 'coding.approved_edit' && (
                      <label>
                        File mục tiêu được phép sửa (phân tách bằng dấu phẩy, bắt buộc qua ApprovalGate)
                        <input
                          value={aiderTargetFilesInput}
                          onChange={(e) => setAiderTargetFilesInput(e.target.value)}
                          placeholder="vd: src/utils/example.ts"
                        />
                      </label>
                    )}

                  {selectedStation.agent.provider === 'aider' &&
                    selectedStation.agent.modelSource === 'api_model' && (
                      <label className="aio-check">
                        <input
                          type="checkbox"
                          checked={aiderAllowPaid}
                          onChange={(e) => setAiderAllowPaid(e.target.checked)}
                        />
                        Tôi xác nhận đồng ý gọi API provider có thể phát sinh chi phí
                      </label>
                    )}

                  {activeCap.endsWith('.read_only') && (
                    <label>
                      Thư mục con trong workspace (tùy chọn)
                      <input
                        value={workingSubdir}
                        onChange={(e) => setWorkingSubdir(e.target.value)}
                        placeholder="vd: src/components/aiOffice"
                      />
                    </label>
                  )}

                  <div className="aio-two-col">
                    <label>
                      Ưu tiên
                      <select
                        value={priority}
                        onChange={(e) => setPriority(e.target.value as TaskPriority)}
                      >
                        <option value="low">Low</option>
                        <option value="normal">Normal</option>
                        <option value="high">High</option>
                        <option value="critical">Critical</option>
                      </select>
                    </label>
                    <label>
                      Phụ thuộc (dependsOn)
                      <select
                        value={dependsOnId}
                        onChange={(e) => setDependsOnId(e.target.value)}
                      >
                        <option value="">Không phụ thuộc</option>
                        {runtime.tasks.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.id} · {t.status}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {(selectedStation.runtimeTag === 'LOCAL_ENGINE' ||
                    selectedStation.agent.provider === 'qwen' ||
                    selectedStation.agent.provider === 'aider') && (
                    <label className="aio-check">
                      <input
                        type="checkbox"
                        checked={requireApproval}
                        onChange={(e) => setRequireApproval(e.target.checked)}
                      />
                      Yêu cầu ApprovalGate phê duyệt trước khi chạy
                    </label>
                  )}

                  {formError && (
                    <div className="aio-error-box">
                      <AlertCircle size={13} />
                      <span>{formError}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    className="btn-primary"
                    disabled={
                      selectedStation.visualStatus === 'disconnected' ||
                      selectedStation.visualStatus === 'unavailable'
                    }
                    title={
                      selectedStation.visualStatus === 'disconnected'
                        ? 'Cần kết nối Local Runtime Bridge trước khi chạy External CLI'
                        : 'Đưa nhiệm vụ vào TaskOrchestrator'
                    }
                  >
                    <Send size={13} /> Giao nhiệm vụ
                  </button>
                </form>
              )}

              {/* History on this station */}
              <div className="aio-block">
                <h4>Lịch sử thực thi ({selectedStation.recentTasks.length})</h4>
                {selectedStation.recentTasks.length === 0 ? (
                  <p className="aio-muted">Chưa có tác vụ nào được giao cho vai trò này.</p>
                ) : (
                  <div className="aio-mini-list">
                    {selectedStation.recentTasks.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        className="aio-mini-task"
                        onClick={() => {
                          setSelectedTaskId(t.id)
                          setInspectorTab('tasks')
                        }}
                      >
                        <span className="mono">{t.id}</span>
                        <strong>{t.title}</strong>
                        <span className={`aio-task-st st-${t.status}`}>{t.status}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: TASK QUEUE, APPROVALS, STDOUT/STDERR */}
          {inspectorTab === 'tasks' && (
            <div className="aio-panel-scroll">
              {appliedNotice && (
                <div className="aio-ok-box">
                  <CheckCircle2 size={13} />
                  <span>{appliedNotice}</span>
                </div>
              )}

              {runtime.tasks.length === 0 ? (
                <p className="aio-muted">
                  Hàng đợi trống. Chọn một Agent đang sẵn sàng ở tab Agent để giao nhiệm vụ thật.
                </p>
              ) : (
                <div className="aio-task-list">
                  {runtime.tasks.map((task) => (
                    <div
                      key={task.id}
                      className={`aio-task-card ${selectedTask?.id === task.id ? 'selected' : ''}`}
                      onClick={() => setSelectedTaskId(task.id)}
                    >
                      <div className="aio-task-top">
                        <span className="mono">{task.id}</span>
                        <span className={`aio-task-st st-${task.status}`}>{task.status}</span>
                      </div>
                      <strong>{task.title}</strong>
                      <div className="aio-task-meta mono">
                        <span>{task.capability}</span>
                        <span>· {task.priority}</span>
                        {task.assignedAgentId && <span>· {task.assignedAgentId}</span>}
                        {task.dependsOn.length > 0 && (
                          <span>· deps: {task.dependsOn.join(',')}</span>
                        )}
                      </div>

                      <div className="aio-task-actions" onClick={(e) => e.stopPropagation()}>
                        {task.status === 'awaiting_approval' && (
                          <>
                            <button
                              type="button"
                              className="btn-primary"
                              onClick={() => runtime.approveTask(task.id, 'user-operator')}
                            >
                              <ShieldCheck size={12} /> Phê duyệt
                            </button>
                            <button
                              type="button"
                              className="btn-secondary"
                              onClick={() =>
                                runtime.rejectTask(task.id, 'user-operator', 'Từ chối từ AI Office')
                              }
                            >
                              <XCircle size={12} /> Từ chối
                            </button>
                          </>
                        )}
                        {(task.status === 'queued' ||
                          task.status === 'blocked' ||
                          task.status === 'running') && (
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => void runtime.cancelTask(task.id)}
                          >
                            <XCircle size={12} /> Hủy
                          </button>
                        )}
                        {(task.status === 'failed' || task.status === 'cancelled') &&
                          (!task.requiresWriteApproval || task.approvalStatus === 'approved') && (
                            <button
                              type="button"
                              className="btn-secondary"
                              onClick={() => runtime.retryTask(task.id)}
                            >
                              <RefreshCw size={12} /> Chạy lại
                            </button>
                          )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Selected Task Output & Real Logs */}
              {selectedTask && (
                <div className="aio-block aio-task-detail">
                  <h4>
                    Chi tiết {selectedTask.id} · {selectedTask.status}
                  </h4>
                  {selectedTask.error && (
                    <div className="aio-error-box">
                      <AlertCircle size={13} />
                      <span>{selectedTask.error}</span>
                    </div>
                  )}
                  {selectedTask.output && (
                    <>
                      <div className="aio-kv">
                        <span>Nguồn</span>
                        <strong className="mono">
                          {selectedTask.output.source}
                          {selectedTask.output.provider ? ` (${selectedTask.output.provider})` : ''} ·{' '}
                          {selectedTask.output.durationMs}ms
                        </strong>
                      </div>
                      <p className="aio-desc">{selectedTask.output.summary}</p>

                      {/* Explicit user-confirmed apply actions for LOCAL_ENGINE results */}
                      {selectedTask.capability === 'circuit.autowire' &&
                        Boolean(selectedTask.output.data) && (
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={() => {
                              const design = selectedTask.output?.data as AutoCircuitDesignResult
                              if (!design?.wiring) return
                              onApplyApprovedCircuit(
                                design.wiring.parts,
                                design.wiring.wires,
                                design.plan.summary,
                              )
                              setAppliedNotice(
                                `Đã áp dụng sơ đồ từ ${selectedTask.id} (${design.wiring.parts.length} LK, ${design.wiring.wires.length} dây) vào Sơ đồ 2D & Thiết kế 3D.`,
                              )
                            }}
                          >
                            <ShieldCheck size={13} /> Xác nhận áp dụng sơ đồ vào 2D & 3D
                          </button>
                        )}

                      {selectedTask.capability === 'firmware.codegen' &&
                        Boolean(selectedTask.output.data) && (
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={() => {
                              const data = selectedTask.output?.data as { code?: string }
                              if (!data?.code) return
                              onApplyApprovedCode(data.code)
                              setAppliedNotice(
                                `Đã áp dụng code ESP32 từ ${selectedTask.id} vào tab Lập trình ESP32.`,
                              )
                            }}
                          >
                            <ShieldCheck size={13} /> Xác nhận áp dụng code vào Editor
                          </button>
                        )}

                      {selectedTask.output.stdout && (
                        <div className="aio-console">
                          <strong>stdout</strong>
                          <pre>{selectedTask.output.stdout}</pre>
                        </div>
                      )}
                      {selectedTask.output.stderr && (
                        <div className="aio-console err">
                          <strong>stderr</strong>
                          <pre>{selectedTask.output.stderr}</pre>
                        </div>
                      )}
                    </>
                  )}

                  <div className="aio-console">
                    <strong>Runtime Logs ({selectedTask.logs.length})</strong>
                    {selectedTask.logs.length === 0 ? (
                      <p className="aio-muted">Chưa có log.</p>
                    ) : (
                      <pre>
                        {selectedTask.logs
                          .map(
                            (l) =>
                              `[${l.timestamp.slice(11, 19)}] [${l.stream}] ${l.message}`,
                          )
                          .join('\n')}
                      </pre>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: REAL RUNTIME EVENTS */}
          {inspectorTab === 'events' && (
            <div className="aio-panel-scroll">
              {runtime.events.length === 0 ? (
                <p className="aio-muted">Chưa có sự kiện runtime nào được ghi nhận.</p>
              ) : (
                <div className="aio-event-list mono">
                  {runtime.events.map((ev) => (
                    <div key={ev.seq} className="aio-event-row">
                      <div className="aio-event-meta">
                        <span>#{ev.seq}</span>
                        <span>{ev.timestamp.slice(11, 19)}</span>
                        <strong>{ev.type}</strong>
                        {ev.agentId && <span>@{ev.agentId}</span>}
                        {ev.taskId && <span>[{ev.taskId}]</span>}
                      </div>
                      <div>{ev.message}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}
