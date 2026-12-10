import { useCallback, useEffect, useState } from 'react'
import {
  AIDER_ADAPTER_ID,
  AiderAdapter,
  AgentRegistry,
  ApprovalGate,
  ArtifactStore,
  EngineeringWorkflowManager,
  LOCAL_BRIDGE_ADAPTER_ID,
  LocalBridgeHttpAdapter,
  LocalEngineeringAdapter,
  OPENCODE_ADAPTER_ID,
  OpenCodeAdapter,
  QWEN_ADAPTER_ID,
  QwenCodeAdapter,
  TaskOrchestrator,
  computeOfficeWorkstationStates,
  type ApprovalRequest,
  type CreateWorkflowInput,
  type OfficeWorkstationSnapshot,
  type OrchestratorEvent,
  type OrchestratorTask,
  type RuntimeHealth,
  type TaskSubmission,
  type WorkflowRunSnapshot,
} from '../../engine/aiOffice'

/* ==========================================================================
   Phase 2 · Shared AI Office Runtime Controller
   --------------------------------------------------------------------------
   Giữ một thể hiện thật duy nhất của `AgentRegistry`, `ApprovalGate`,
   `LocalEngineeringAdapter`, `LocalBridgeHttpAdapter` và `TaskOrchestrator`
   xuyên suốt phiên làm việc của PDUAV-LAB (chuyển tab không làm mất lịch sử
   task, log stdout/stderr hay trạng thái kết nối Bridge).
   ========================================================================== */

interface RuntimeSingleton {
  registry: AgentRegistry
  approvalGate: ApprovalGate
  localAdapter: LocalEngineeringAdapter
  bridgeAdapter: LocalBridgeHttpAdapter
  openCodeAdapter: OpenCodeAdapter
  qwenAdapter: QwenCodeAdapter
  aiderAdapter: AiderAdapter
  orchestrator: TaskOrchestrator
  artifacts: ArtifactStore
  workflowManager: EngineeringWorkflowManager
  bridgeUrl: string
  bridgeToken: string
  lastBridgeHealth: RuntimeHealth | null
}

let singleton: RuntimeSingleton | null = null

function getRuntimeSingleton(): RuntimeSingleton {
  if (!singleton) {
    const registry = new AgentRegistry()
    const approvalGate = new ApprovalGate()
    const localAdapter = new LocalEngineeringAdapter()
    const bridgeUrl = 'http://127.0.0.1:8787'
    const bridgeAdapter = new LocalBridgeHttpAdapter({ baseUrl: bridgeUrl, token: '' })
    const openCodeAdapter = new OpenCodeAdapter({ baseUrl: bridgeUrl, token: '' })
    const qwenAdapter = new QwenCodeAdapter({ baseUrl: bridgeUrl, token: '' })
    const aiderAdapter = new AiderAdapter({ baseUrl: bridgeUrl, token: '' })
    const orchestrator = new TaskOrchestrator({
      registry,
      approvalGate,
      adapters: [localAdapter, bridgeAdapter, openCodeAdapter, qwenAdapter, aiderAdapter],
    })
    const artifacts = new ArtifactStore()
    const workflowManager = new EngineeringWorkflowManager({
      registry,
      orchestrator,
      artifacts,
    })
    singleton = {
      registry,
      approvalGate,
      localAdapter,
      bridgeAdapter,
      openCodeAdapter,
      qwenAdapter,
      aiderAdapter,
      orchestrator,
      artifacts,
      workflowManager,
      bridgeUrl,
      bridgeToken: '',
      lastBridgeHealth: null,
    }
  }
  return singleton
}

export interface AiOfficeStateSnapshot {
  workstations: OfficeWorkstationSnapshot[]
  tasks: OrchestratorTask[]
  approvals: ApprovalRequest[]
  events: OrchestratorEvent[]
  workflows: WorkflowRunSnapshot[]
  bridgeUrl: string
  bridgeToken: string
  bridgeHealth: RuntimeHealth | null
  checkingBridge: boolean
}

function captureSnapshot(rt: RuntimeSingleton, checkingBridge: boolean): AiOfficeStateSnapshot {
  return {
    workstations: computeOfficeWorkstationStates(rt.registry, rt.orchestrator),
    tasks: rt.orchestrator
      .listTasks()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    approvals: rt.approvalGate.listAll().reverse(),
    events: rt.orchestrator.getEvents().reverse(),
    workflows: rt.workflowManager.listWorkflows(),
    bridgeUrl: rt.bridgeUrl,
    bridgeToken: rt.bridgeToken,
    bridgeHealth: rt.lastBridgeHealth,
    checkingBridge,
  }
}

export function useAiOfficeRuntime() {
  const [checkingBridge, setCheckingBridge] = useState(false)
  const [snapshot, setSnapshot] = useState<AiOfficeStateSnapshot>(() =>
    captureSnapshot(getRuntimeSingleton(), false),
  )

  const sync = useCallback((checking = false) => {
    const rt = getRuntimeSingleton()
    setSnapshot(captureSnapshot(rt, checking))
  }, [])

  useEffect(() => {
    const rt = getRuntimeSingleton()
    const unsubOrch = rt.orchestrator.subscribe(() => {
      setSnapshot((prev) => captureSnapshot(rt, prev.checkingBridge))
    })
    const unsubWf = rt.workflowManager.subscribe(() => {
      setSnapshot((prev) => captureSnapshot(rt, prev.checkingBridge))
    })
    return () => {
      unsubOrch()
      unsubWf()
    }
  }, [])

  const connectBridge = useCallback(
    async (baseUrl: string, token: string): Promise<RuntimeHealth> => {
      const rt = getRuntimeSingleton()
      setCheckingBridge(true)
      sync(true)
      try {
        const nextAdapter = new LocalBridgeHttpAdapter({
          baseUrl: baseUrl.trim() || 'http://127.0.0.1:8787',
          token: token.trim(),
        })
        const nextOpenCodeAdapter = new OpenCodeAdapter({
          baseUrl: baseUrl.trim() || 'http://127.0.0.1:8787',
          token: token.trim(),
        })
        const nextQwenAdapter = new QwenCodeAdapter({
          baseUrl: baseUrl.trim() || 'http://127.0.0.1:8787',
          token: token.trim(),
        })
        const nextAiderAdapter = new AiderAdapter({
          baseUrl: baseUrl.trim() || 'http://127.0.0.1:8787',
          token: token.trim(),
        })
        rt.bridgeAdapter = nextAdapter
        rt.openCodeAdapter = nextOpenCodeAdapter
        rt.qwenAdapter = nextQwenAdapter
        rt.aiderAdapter = nextAiderAdapter
        rt.bridgeUrl = nextAdapter.getBaseUrl()
        rt.bridgeToken = token.trim()
        rt.orchestrator.registerAdapter(nextAdapter)
        rt.orchestrator.registerAdapter(nextOpenCodeAdapter)
        rt.orchestrator.registerAdapter(nextQwenAdapter)
        rt.orchestrator.registerAdapter(nextAiderAdapter)

        const healths = await rt.orchestrator.refreshRuntimeHealth()
        const bridgeHealth =
          healths.find((h) => h.adapterId === LOCAL_BRIDGE_ADAPTER_ID) ?? null
        rt.lastBridgeHealth = bridgeHealth
        setCheckingBridge(false)
        sync(false)
        if (!bridgeHealth) {
          throw new Error('Không nhận được phản hồi kiểm tra sức khỏe từ LocalBridgeHttpAdapter.')
        }
        return bridgeHealth
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        const nowIso = new Date().toISOString()
        const failedHealth: RuntimeHealth = {
          adapterId: LOCAL_BRIDGE_ADAPTER_ID,
          kind: 'external_cli',
          healthy: false,
          reachable: false,
          mode: 'read_only',
          checkedAt: nowIso,
          agents: [],
          error: message,
        }
        rt.lastBridgeHealth = failedHealth
        rt.registry.syncRuntimeHealth(failedHealth)
        rt.registry.syncRuntimeHealth({ ...failedHealth, adapterId: OPENCODE_ADAPTER_ID })
        rt.registry.syncRuntimeHealth({ ...failedHealth, adapterId: QWEN_ADAPTER_ID })
        rt.registry.syncRuntimeHealth({ ...failedHealth, adapterId: AIDER_ADAPTER_ID })
        setCheckingBridge(false)
        sync(false)
        return failedHealth
      }
    },
    [sync],
  )

  const disconnectBridge = useCallback(async () => {
    const rt = getRuntimeSingleton()
    rt.bridgeToken = ''
    rt.bridgeAdapter.setToken('')
    rt.openCodeAdapter.setToken('')
    rt.qwenAdapter.setToken('')
    rt.aiderAdapter.setToken('')
    const healths = await rt.orchestrator.refreshRuntimeHealth()
    rt.lastBridgeHealth =
      healths.find((h) => h.adapterId === LOCAL_BRIDGE_ADAPTER_ID) ?? null
    sync(false)
  }, [sync])

  const submitTask = useCallback(
    (submission: TaskSubmission): OrchestratorTask => {
      const rt = getRuntimeSingleton()
      const task = rt.orchestrator.submitTask(submission)
      sync(checkingBridge)
      return task
    },
    [checkingBridge, sync],
  )

  const approveTask = useCallback(
    (taskId: string, decidedBy = 'user-operator', reason?: string) => {
      const rt = getRuntimeSingleton()
      const res = rt.orchestrator.approveTask(taskId, decidedBy, reason)
      sync(checkingBridge)
      return res
    },
    [checkingBridge, sync],
  )

  const rejectTask = useCallback(
    (taskId: string, decidedBy = 'user-operator', reason?: string) => {
      const rt = getRuntimeSingleton()
      const res = rt.orchestrator.rejectTask(taskId, decidedBy, reason)
      sync(checkingBridge)
      return res
    },
    [checkingBridge, sync],
  )

  const cancelTask = useCallback(
    async (taskId: string) => {
      const rt = getRuntimeSingleton()
      const ok = await rt.orchestrator.cancelTask(taskId)
      sync(checkingBridge)
      return ok
    },
    [checkingBridge, sync],
  )

  const retryTask = useCallback(
    (taskId: string) => {
      const rt = getRuntimeSingleton()
      const res = rt.orchestrator.retryTask(taskId)
      sync(checkingBridge)
      return res
    },
    [checkingBridge, sync],
  )

  const pauseAgent = useCallback(
    (agentId: string) => {
      const rt = getRuntimeSingleton()
      rt.orchestrator.pauseAgent(agentId)
      sync(checkingBridge)
    },
    [checkingBridge, sync],
  )

  const resumeAgent = useCallback(
    (agentId: string) => {
      const rt = getRuntimeSingleton()
      rt.orchestrator.resumeAgent(agentId)
      sync(checkingBridge)
    },
    [checkingBridge, sync],
  )

  const launchWorkflow = useCallback(
    async (input: CreateWorkflowInput): Promise<WorkflowRunSnapshot> => {
      const rt = getRuntimeSingleton()
      const created = rt.workflowManager.createWorkflow(input)
      sync(checkingBridge)
      return rt.workflowManager.startWorkflow(created.id)
    },
    [checkingBridge, sync],
  )

  const approveWorkflowGate = useCallback(
    async (workflowId: string, stageId: 'approval' | 'integration_approval', actor = 'user-operator') => {
      const rt = getRuntimeSingleton()
      return rt.workflowManager.approveGate(workflowId, stageId, actor)
    },
    [],
  )

  const rejectWorkflowGate = useCallback(
    (workflowId: string, stageId: 'approval' | 'integration_approval', actor = 'user-operator', reason?: string) => {
      const rt = getRuntimeSingleton()
      return rt.workflowManager.rejectGate(workflowId, stageId, actor, reason)
    },
    [],
  )

  const resumeWorkflow = useCallback(async (workflowId: string) => {
    const rt = getRuntimeSingleton()
    return rt.workflowManager.resumeWorkflow(workflowId)
  }, [])

  const cancelWorkflow = useCallback(async (workflowId: string) => {
    const rt = getRuntimeSingleton()
    return rt.workflowManager.cancelWorkflow(workflowId)
  }, [])

  const verifyAiderLlm = useCallback(
    async (options?: { model?: string; allowPaidModel?: boolean; timeoutMs?: number }) => {
      const rt = getRuntimeSingleton()
      const result = await rt.aiderAdapter.verifyLlm(options)
      await rt.orchestrator.refreshRuntimeHealth()
      sync(checkingBridge)
      return result
    },
    [checkingBridge, sync],
  )

  return {
    ...snapshot,
    connectBridge,
    disconnectBridge,
    submitTask,
    approveTask,
    rejectTask,
    cancelTask,
    retryTask,
    pauseAgent,
    resumeAgent,
    verifyAiderLlm,
    launchWorkflow,
    approveWorkflowGate,
    rejectWorkflowGate,
    resumeWorkflow,
    cancelWorkflow,
  }
}
