import type { HardwareComponent, PlacedPart, SimulationState, Wire } from '../../types/lab'

/* ==========================================================================
   Phase 1A · AI Office Core Types
   --------------------------------------------------------------------------
   Định nghĩa dữ liệu thuần TypeScript cho:
   - Agent Registry (phân tách rõ LOCAL_ENGINE và EXTERNAL_CLI)
   - Runtime Adapter (Local Engineering Engine & Local Bridge HTTP/SSE)
   - Approval Gate (xác nhận rõ ràng trước mọi thao tác ghi)
   - Task Orchestrator (hàng đợi ưu tiên, phụ thuộc DAG, hủy/thử lại thật)
   ========================================================================== */

export type AgentKind = 'local_engine' | 'external_cli'

export type ExternalCliProvider = 'agy' | 'gemini' | 'claude' | 'opencode' | 'qwen' | 'aider'

export type AgentExecutionMode = 'read_only' | 'write_approved'

export type AgentStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'error'
  | 'disconnected'
  | 'unavailable'

export type AgentCapability =
  | 'circuit.plan'
  | 'circuit.autowire'
  | 'circuit.erc'
  | 'firmware.codegen'
  | 'firmware.validate'
  | 'analysis.read_only'
  | 'coding.read_only'
  | 'coding.approved_edit'
  | 'frontend.read_only'
  | 'refactor.read_only'
  | 'review.read_only'

export type AuthVerificationStatus =
  | 'not_applicable'
  | 'unverified_until_run'
  | 'free_tier_only'
  | 'verified'
  | 'auth_required'
  | 'model_unavailable'
  | 'unavailable'

export type AiderModelSource =
  | 'local_model'
  | 'api_model'
  | 'auth_required'
  | 'model_unavailable'

export type AiderReadinessState =
  | 'not_installed'
  | 'auth_required'
  | 'model_unavailable'
  | 'installed'
  | 'ready'
  | 'running'
  | 'failed'

export interface AgentMetrics {
  completedTasks: number
  failedTasks: number
  cancelledTasks: number
  totalDurationMs: number
  lastHeartbeatAt: string | null
  lastError: string | null
}

export interface AgentRecord {
  id: string
  name: string
  kind: AgentKind
  provider?: ExternalCliProvider
  adapterId: string
  status: AgentStatus
  executionMode: AgentExecutionMode
  capabilities: AgentCapability[]
  maxConcurrentTasks: number
  activeTaskIds: string[]
  binaryPath?: string
  version?: string
  authStatus: AuthVerificationStatus
  readOnlyEnforced: boolean
  availableModels?: string[]
  freeModels?: string[]
  defaultModel?: string
  authenticatedProviders?: string[]
  modelSource?: AiderModelSource
  readinessState?: AiderReadinessState
  llmVerified?: boolean
  llmVerifiedAt?: string | null
  setupHint?: string
  metrics: AgentMetrics
  note: string
}

export interface ProbedAgentStatus {
  id: string
  provider: ExternalCliProvider
  binaryFound: boolean
  binaryPath?: string
  version?: string
  status: AgentStatus
  authStatus: AuthVerificationStatus
  readOnlyEnforced: boolean
  availableModels?: string[]
  freeModels?: string[]
  defaultModel?: string
  authenticatedProviders?: string[]
  modelSource?: AiderModelSource
  readinessState?: AiderReadinessState
  llmVerified?: boolean
  llmVerifiedAt?: string | null
  setupHint?: string
  note?: string
}

export interface RuntimeHealth {
  adapterId: string
  kind: AgentKind
  healthy: boolean
  reachable: boolean
  mode: AgentExecutionMode
  checkedAt: string
  agents: ProbedAgentStatus[]
  error?: string
}

export type ApprovalStatus = 'not_required' | 'pending' | 'approved' | 'rejected'

export interface ApprovalRequest {
  id: string
  taskId: string
  agentId?: string
  action: 'file_write' | 'circuit_apply' | 'cli_execute'
  summary: string
  targetPaths: string[]
  requestedAt: string
  status: Exclude<ApprovalStatus, 'not_required'>
  decidedAt?: string
  decidedBy?: string
  reason?: string
}

export type TaskPriority = 'low' | 'normal' | 'high' | 'critical'

export type TaskStatus =
  | 'queued'
  | 'blocked'
  | 'awaiting_approval'
  | 'assigned'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface LocalCircuitDesignPayload {
  request: string
  catalog: HardwareComponent[]
}

export interface LocalErcPayload {
  catalog: HardwareComponent[]
  parts: PlacedPart[]
  wires: Wire[]
}

export interface LocalCodegenPayload {
  parts: PlacedPart[]
  wires: Wire[]
  sim: SimulationState
  code?: string
}

export interface ExternalCliAnalysisPayload {
  prompt: string
  /** Đường dẫn tương đối bên trong workspace (chỉ đọc). */
  workingSubdir?: string
  /** Danh sách file ngữ cảnh chỉ-đọc trong workspace (dùng cho Aider `--read`). */
  readOnlyFiles?: string[]
  /** Model chỉ định (OpenCode khóa nhóm `*-free`; Qwen/Aider khóa billing guard). */
  model?: string
  /** Loại xác thực cho CLI hỗ trợ nhiều auth type (ví dụ Qwen: `qwen-oauth`). */
  authType?: string
  /** Mặc định false để chặn phát sinh API billing ngoài ý muốn. */
  allowPaidModel?: boolean
  /** Thời gian tối đa (ms), mặc định bị giới hạn bởi Bridge. */
  timeoutMs?: number
}

export type TaskPayload =
  | LocalCircuitDesignPayload
  | LocalErcPayload
  | LocalCodegenPayload
  | ExternalCliAnalysisPayload
  | Record<string, unknown>

export interface TaskSubmission {
  id?: string
  title: string
  capability: AgentCapability
  /** Chỉ định đích danh Agent (bắt buộc với external_cli hoặc khi cần ép Agent). */
  preferredAgentId?: string
  priority?: TaskPriority
  dependsOn?: string[]
  payload: TaskPayload
  /** Bắt buộc = true khi giao nhiệm vụ cho external_cli (người dùng chủ động giao). */
  userInitiated?: boolean
  /** Đánh dấu tác vụ có yêu cầu xác nhận qua ApprovalGate trước khi chạy. */
  requiresWriteApproval?: boolean
  approvalAction?: 'file_write' | 'circuit_apply' | 'cli_execute'
  approvalSummary?: string
  targetPaths?: string[]
}

export interface TaskLogEntry {
  timestamp: string
  stream: 'stdout' | 'stderr' | 'system'
  message: string
}

export interface TaskOutput {
  source: 'LOCAL_ENGINE' | 'EXTERNAL_CLI'
  provider?: ExternalCliProvider
  summary: string
  data?: unknown
  stdout?: string
  stderr?: string
  exitCode?: number | null
  readOnlyEnforced: boolean
  durationMs: number
}

export interface OrchestratorTask {
  id: string
  title: string
  capability: AgentCapability
  preferredAgentId?: string
  assignedAgentId?: string
  priority: TaskPriority
  dependsOn: string[]
  status: TaskStatus
  userInitiated: boolean
  requiresWriteApproval: boolean
  approvalAction?: 'file_write' | 'circuit_apply' | 'cli_execute'
  approvalStatus: ApprovalStatus
  approvalRequestId?: string
  targetPaths: string[]
  payload: TaskPayload
  logs: TaskLogEntry[]
  output?: TaskOutput
  error?: string
  createdAt: string
  startedAt?: string
  finishedAt?: string
  attempts: number
}

export type OrchestratorEventType =
  | 'agent.registered'
  | 'agent.unregistered'
  | 'agent.status_changed'
  | 'runtime.health_checked'
  | 'approval.requested'
  | 'approval.decided'
  | 'task.queued'
  | 'task.blocked'
  | 'task.awaiting_approval'
  | 'task.assigned'
  | 'task.started'
  | 'task.log'
  | 'task.completed'
  | 'task.failed'
  | 'task.cancelled'

export interface OrchestratorEvent {
  seq: number
  timestamp: string
  type: OrchestratorEventType
  agentId?: string
  taskId?: string
  approvalId?: string
  message: string
  detail?: unknown
}

export interface RuntimeExecutionContext {
  task: OrchestratorTask
  agent: AgentRecord
  signal: AbortSignal
  onLog: (entry: TaskLogEntry) => void
}

export interface AgentRuntimeAdapter {
  readonly id: string
  readonly kind: AgentKind
  readonly mode: AgentExecutionMode
  checkHealth(signal?: AbortSignal): Promise<RuntimeHealth>
  execute(ctx: RuntimeExecutionContext): Promise<TaskOutput>
  cancel(taskId: string): Promise<boolean>
}
