import type {
  AgentCapability,
  AgentRecord,
  AgentStatus,
  RuntimeHealth,
} from './types'

/* ==========================================================================
   Phase 1A · Agent Registry
   --------------------------------------------------------------------------
   Nguồn trạng thái duy nhất cho mọi Agent & Local Engineering Worker.
   Nguyên tắc trung thực:
   - External CLI Agents (agy, gemini, claude) mặc định luôn ở trạng thái
     `disconnected` cho đến khi nhận được kết quả health-check thật từ
     LocalBridgeHttpAdapter.
   - Local Engineering Workers chạy các engine có thật trong PDUAV-LAB và
     luôn được gắn `kind: 'local_engine'`, không giả danh LLM Agent.
   ========================================================================== */

export const LOCAL_ENGINE_ADAPTER_ID = 'adapter-local-engine'
export const LOCAL_BRIDGE_ADAPTER_ID = 'adapter-local-bridge'
export const OPENCODE_ADAPTER_ID_REF = 'adapter-opencode'
export const QWEN_ADAPTER_ID_REF = 'adapter-qwen'
export const AIDER_ADAPTER_ID_REF = 'adapter-aider'

function emptyMetrics() {
  return {
    completedTasks: 0,
    failedTasks: 0,
    cancelledTasks: 0,
    totalDurationMs: 0,
    lastHeartbeatAt: null,
    lastError: null,
  }
}

/**
 * Bộ Agent mặc định phản ánh trung thực kiến trúc PDUAV-LAB:
 * - 3 Local Deterministic Workers (chạy engine kỹ thuật đã kiểm thử)
 * - 3 External CLI Agents (mặc định `disconnected` cho tới khi Bridge xác minh)
 */
export function createDefaultAgentRecords(): AgentRecord[] {
  return [
    {
      id: 'worker-circuit-planner',
      name: 'Circuit Planner & Auto-Wiring Worker',
      kind: 'local_engine',
      adapterId: LOCAL_ENGINE_ADAPTER_ID,
      status: 'idle',
      executionMode: 'read_only',
      capabilities: ['circuit.plan', 'circuit.autowire'],
      maxConcurrentTasks: 1,
      activeTaskIds: [],
      authStatus: 'not_applicable',
      readOnlyEnforced: true,
      metrics: emptyMetrics(),
      note: 'LOCAL_ENGINE · Chạy thật circuitPlanner + pinMappingEngine + autoWiringEngine',
    },
    {
      id: 'worker-erc-auditor',
      name: 'ERC Topology Auditor Worker',
      kind: 'local_engine',
      adapterId: LOCAL_ENGINE_ADAPTER_ID,
      status: 'idle',
      executionMode: 'read_only',
      capabilities: ['circuit.erc'],
      maxConcurrentTasks: 1,
      activeTaskIds: [],
      authStatus: 'not_applicable',
      readOnlyEnforced: true,
      metrics: emptyMetrics(),
      note: 'LOCAL_ENGINE · Chạy thật runCircuitErc (ERC-001..ERC-011)',
    },
    {
      id: 'worker-esp32-codegen',
      name: 'ESP32 Firmware & Static Check Worker',
      kind: 'local_engine',
      adapterId: LOCAL_ENGINE_ADAPTER_ID,
      status: 'idle',
      executionMode: 'read_only',
      capabilities: ['firmware.codegen', 'firmware.validate'],
      maxConcurrentTasks: 1,
      activeTaskIds: [],
      authStatus: 'not_applicable',
      readOnlyEnforced: true,
      metrics: emptyMetrics(),
      note: 'LOCAL_ENGINE · Chạy thật generateCodeFromCircuit + validateEsp32Code',
    },
    {
      id: 'cli-claude',
      name: 'Claude Code CLI (Read-Only)',
      kind: 'external_cli',
      provider: 'claude',
      adapterId: LOCAL_BRIDGE_ADAPTER_ID,
      status: 'disconnected',
      executionMode: 'read_only',
      capabilities: ['analysis.read_only'],
      maxConcurrentTasks: 1,
      activeTaskIds: [],
      authStatus: 'unverified_until_run',
      readOnlyEnforced: true,
      metrics: emptyMetrics(),
      note: 'EXTERNAL_CLI · Cần Local Runtime Bridge đang chạy ở chế độ READ-ONLY',
    },
    {
      id: 'cli-gemini',
      name: 'Gemini CLI (Read-Only)',
      kind: 'external_cli',
      provider: 'gemini',
      adapterId: LOCAL_BRIDGE_ADAPTER_ID,
      status: 'disconnected',
      executionMode: 'read_only',
      capabilities: ['analysis.read_only'],
      maxConcurrentTasks: 1,
      activeTaskIds: [],
      authStatus: 'unverified_until_run',
      readOnlyEnforced: true,
      metrics: emptyMetrics(),
      note: 'EXTERNAL_CLI · Cần Local Runtime Bridge đang chạy ở chế độ READ-ONLY',
    },
    {
      id: 'cli-agy',
      name: 'Antigravity CLI (Read-Only)',
      kind: 'external_cli',
      provider: 'agy',
      adapterId: LOCAL_BRIDGE_ADAPTER_ID,
      status: 'disconnected',
      executionMode: 'read_only',
      capabilities: ['analysis.read_only'],
      maxConcurrentTasks: 1,
      activeTaskIds: [],
      authStatus: 'unverified_until_run',
      readOnlyEnforced: true,
      metrics: emptyMetrics(),
      note: 'EXTERNAL_CLI · Cần Local Runtime Bridge đang chạy ở chế độ READ-ONLY',
    },
    {
      id: 'cli-opencode',
      name: 'OpenCode CLI (Coding · Frontend · Refactor · Review)',
      kind: 'external_cli',
      provider: 'opencode',
      adapterId: OPENCODE_ADAPTER_ID_REF,
      status: 'disconnected',
      executionMode: 'read_only',
      capabilities: [
        'coding.read_only',
        'frontend.read_only',
        'refactor.read_only',
        'review.read_only',
        'analysis.read_only',
      ],
      maxConcurrentTasks: 1,
      activeTaskIds: [],
      authStatus: 'unverified_until_run',
      readOnlyEnforced: true,
      metrics: emptyMetrics(),
      note: 'EXTERNAL_CLI · OpenCode READ-ONLY (--agent plan, khóa model *-free tránh billing)',
    },
    {
      id: 'cli-qwen',
      name: 'Qwen Code CLI (Read-Only · Coding · Review)',
      kind: 'external_cli',
      provider: 'qwen',
      adapterId: QWEN_ADAPTER_ID_REF,
      status: 'disconnected',
      executionMode: 'read_only',
      capabilities: [
        'coding.read_only',
        'frontend.read_only',
        'refactor.read_only',
        'review.read_only',
        'analysis.read_only',
      ],
      maxConcurrentTasks: 1,
      activeTaskIds: [],
      authStatus: 'unverified_until_run',
      readOnlyEnforced: true,
      metrics: emptyMetrics(),
      note: 'EXTERNAL_CLI · Qwen Code CLI READ-ONLY (--approval-mode plan, khóa billing guard)',
    },
    {
      id: 'cli-aider',
      name: 'Aider CLI (Ask · Review · Approved Edit)',
      kind: 'external_cli',
      provider: 'aider',
      adapterId: AIDER_ADAPTER_ID_REF,
      status: 'disconnected',
      executionMode: 'read_only',
      capabilities: [
        'coding.read_only',
        'coding.approved_edit',
        'frontend.read_only',
        'refactor.read_only',
        'review.read_only',
        'analysis.read_only',
      ],
      maxConcurrentTasks: 1,
      activeTaskIds: [],
      authStatus: 'unverified_until_run',
      readOnlyEnforced: true,
      readinessState: 'not_installed',
      llmVerified: false,
      llmVerifiedAt: null,
      metrics: emptyMetrics(),
      note: 'EXTERNAL_CLI · Aider CLI (READ-ONLY mặc định; chỉnh sửa có phạm vi chỉ sau ApprovalGate)',
    },
  ]
}

function cloneRecord(record: AgentRecord): AgentRecord {
  return {
    ...record,
    capabilities: [...record.capabilities],
    activeTaskIds: [...record.activeTaskIds],
    availableModels: record.availableModels ? [...record.availableModels] : undefined,
    freeModels: record.freeModels ? [...record.freeModels] : undefined,
    authenticatedProviders: record.authenticatedProviders
      ? [...record.authenticatedProviders]
      : undefined,
    metrics: { ...record.metrics },
  }
}

export class AgentRegistry {
  private readonly records = new Map<string, AgentRecord>()

  constructor(initialRecords: AgentRecord[] = createDefaultAgentRecords()) {
    for (const record of initialRecords) {
      this.register(record)
    }
  }

  register(record: AgentRecord): AgentRecord {
    const copy = cloneRecord(record)
    this.records.set(copy.id, copy)
    return cloneRecord(copy)
  }

  unregister(agentId: string): boolean {
    return this.records.delete(agentId)
  }

  get(agentId: string): AgentRecord | undefined {
    const found = this.records.get(agentId)
    return found ? cloneRecord(found) : undefined
  }

  list(): AgentRecord[] {
    return Array.from(this.records.values()).map(cloneRecord)
  }

  listByCapability(capability: AgentCapability): AgentRecord[] {
    return this.list().filter((agent) => agent.capabilities.includes(capability))
  }

  /**
   * Trả về danh sách Agent đang thực sự sẵn sàng nhận thêm task cho capability.
   * Không bao giờ trả về Agent đang `disconnected`, `unavailable`, `paused`, `error`
   * hoặc đã chạm trần `maxConcurrentTasks`.
   */
  listReadyFor(capability: AgentCapability): AgentRecord[] {
    return this.list().filter(
      (agent) =>
        agent.capabilities.includes(capability) &&
        (agent.status === 'idle' || agent.status === 'running') &&
        agent.activeTaskIds.length < agent.maxConcurrentTasks,
    )
  }

  pause(agentId: string): AgentRecord | undefined {
    const current = this.records.get(agentId)
    if (!current) return undefined
    if (current.status === 'disconnected' || current.status === 'unavailable') {
      return cloneRecord(current)
    }
    current.status = 'paused'
    return cloneRecord(current)
  }

  resume(agentId: string): AgentRecord | undefined {
    const current = this.records.get(agentId)
    if (!current) return undefined
    if (current.status !== 'paused') return cloneRecord(current)
    current.status = current.activeTaskIds.length > 0 ? 'running' : 'idle'
    return cloneRecord(current)
  }

  markTaskStarted(agentId: string, taskId: string, nowIso = new Date().toISOString()): AgentRecord | undefined {
    const current = this.records.get(agentId)
    if (!current) return undefined
    if (!current.activeTaskIds.includes(taskId)) {
      current.activeTaskIds.push(taskId)
    }
    current.status = 'running'
    current.metrics.lastHeartbeatAt = nowIso
    return cloneRecord(current)
  }

  markTaskFinished(
    agentId: string,
    taskId: string,
    outcome: 'completed' | 'failed' | 'cancelled',
    durationMs: number,
    errorMessage?: string,
    nowIso = new Date().toISOString(),
  ): AgentRecord | undefined {
    const current = this.records.get(agentId)
    if (!current) return undefined
    current.activeTaskIds = current.activeTaskIds.filter((id) => id !== taskId)
    current.metrics.totalDurationMs += Math.max(0, durationMs)
    current.metrics.lastHeartbeatAt = nowIso

    if (outcome === 'completed') {
      current.metrics.completedTasks += 1
      current.metrics.lastError = null
    } else if (outcome === 'failed') {
      current.metrics.failedTasks += 1
      current.metrics.lastError = errorMessage ?? 'Tác vụ thất bại'
    } else {
      current.metrics.cancelledTasks += 1
    }

    if (current.status !== 'paused' && current.status !== 'disconnected' && current.status !== 'unavailable') {
      current.status = current.activeTaskIds.length > 0 ? 'running' : 'idle'
    }
    return cloneRecord(current)
  }

  /**
   * Đồng bộ trạng thái thật của toàn bộ Agent thuộc `adapterId` từ kết quả `checkHealth()`.
   * Nếu Bridge không kết nối được, toàn bộ Agent thuộc Bridge lập tức chuyển sang `disconnected`.
   */
  syncRuntimeHealth(health: RuntimeHealth): AgentRecord[] {
    const updated: AgentRecord[] = []
    const probedById = new Map(health.agents.map((item) => [item.id, item]))

    for (const record of this.records.values()) {
      if (record.adapterId !== health.adapterId) continue

      record.executionMode = health.mode
      record.metrics.lastHeartbeatAt = health.checkedAt

      if (!health.reachable || !health.healthy) {
        if (record.kind === 'external_cli') {
          record.status = 'disconnected'
          record.metrics.lastError = health.error ?? 'Local Runtime Bridge chưa kết nối'
        } else {
          record.status = 'error'
          record.metrics.lastError = health.error ?? 'Adapter nội bộ gặp lỗi'
        }
        updated.push(cloneRecord(record))
        continue
      }

      const probe = probedById.get(record.id)
      if (probe) {
        record.binaryPath = probe.binaryPath
        record.version = probe.version
        record.authStatus = probe.authStatus
        record.readOnlyEnforced = probe.readOnlyEnforced
        record.availableModels = probe.availableModels ? [...probe.availableModels] : undefined
        record.freeModels = probe.freeModels ? [...probe.freeModels] : undefined
        record.defaultModel = probe.defaultModel
        record.authenticatedProviders = probe.authenticatedProviders
          ? [...probe.authenticatedProviders]
          : undefined
        record.modelSource = probe.modelSource
        record.readinessState = probe.readinessState
        record.llmVerified = probe.llmVerified
        record.llmVerifiedAt = probe.llmVerifiedAt
        record.setupHint = probe.setupHint
        if (probe.note) record.note = probe.note

        if (!probe.binaryFound || probe.status === 'unavailable') {
          record.status = 'unavailable'
          record.metrics.lastError = probe.note ?? 'Không tìm thấy binary CLI trên máy'
        } else if (record.status !== 'paused') {
          const nextStatus: AgentStatus =
            record.activeTaskIds.length > 0 ? 'running' : probe.status === 'idle' ? 'idle' : probe.status
          record.status = nextStatus
          record.metrics.lastError = null
        }
      } else if (record.kind === 'local_engine' && record.status !== 'paused') {
        record.status = record.activeTaskIds.length > 0 ? 'running' : 'idle'
        record.metrics.lastError = null
      } else if (record.kind === 'external_cli') {
        record.status = 'unavailable'
      }

      updated.push(cloneRecord(record))
    }

    return updated
  }
}
