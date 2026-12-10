import type { AgentRegistry } from './agentRegistry'
import type { TaskOrchestrator } from './taskOrchestrator'
import type {
  AgentCapability,
  AgentKind,
  AgentMetrics,
  AgentRecord,
  OrchestratorTask,
} from './types'

/* ==========================================================================
   Phase 2 · AI Office 3D Workstation Role Mapping
   --------------------------------------------------------------------------
   Ánh xạ 8 vai trò kỹ thuật trong văn phòng AI 3D vào đúng các Agent thật
   trong `AgentRegistry` và trạng thái thật từ `TaskOrchestrator`:
   - 3 vai trò LOCAL_ENGINE (Electronics Engineer, Developer, Tester) gắn vào
     3 Local Engineering Workers chạy engine thật của PDUAV-LAB.
   - 3 vai trò EXTERNAL_CLI (Manager, Architect, Reviewer) gắn vào 3 CLI thật
     (`agy`, `claude`, `gemini`) qua Local Runtime Bridge; mặc định là
     `disconnected` cho tới khi Bridge xác minh kết nối thật.
   - 2 vai trò chưa có Runtime Adapter độc lập (3D Engineer, Simulation Engineer)
     được gắn `agentId: null` và hiển thị trung thực là `unavailable` (không
     giả lập online hay tạo số liệu giả).
   ========================================================================== */

export type OfficeRoleId =
  | 'manager'
  | 'architect'
  | 'developer'
  | 'opencode'
  | 'qwen'
  | 'aider'
  | 'electronics'
  | 'engineer_3d'
  | 'simulation'
  | 'tester'
  | 'reviewer'

export type OfficeVisualStatus =
  | 'idle'
  | 'running'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'paused'
  | 'disconnected'
  | 'unavailable'

export interface OfficeRoleDefinition {
  roleId: OfficeRoleId
  title: string
  shortLabel: string
  zone: 'command' | 'engineering'
  description: string
  /** ID thật trong AgentRegistry; `null` nếu vai trò chưa có runtime adapter riêng. */
  agentId: string | null
  expectedRuntime: AgentKind | 'unbound'
  /** Vị trí bàn làm việc trong không gian 3D (world unit). */
  deskPosition: { x: number; z: number; rotationY: number }
  unboundReason?: string
}

export interface OfficeWorkstationSnapshot {
  role: OfficeRoleDefinition
  agent: AgentRecord | null
  runtimeTag: 'LOCAL_ENGINE' | 'EXTERNAL_CLI' | 'UNBOUND'
  visualStatus: OfficeVisualStatus
  capabilities: AgentCapability[]
  currentTask: OrchestratorTask | null
  blockedTasks: OrchestratorTask[]
  recentTasks: OrchestratorTask[]
  metrics: AgentMetrics
  lastError: string | null
  statusReason: string
}

export const OFFICE_STATUS_COLOR: Record<OfficeVisualStatus, string> = {
  idle: '#0ea5e9',
  running: '#3b82f6',
  blocked: '#f59e0b',
  completed: '#10b981',
  failed: '#ef4444',
  paused: '#8b5cf6',
  disconnected: '#64748b',
  unavailable: '#475569',
}

export const OFFICE_STATUS_LABEL: Record<OfficeVisualStatus, string> = {
  idle: 'IDLE',
  running: 'RUNNING',
  blocked: 'BLOCKED',
  completed: 'COMPLETED',
  failed: 'FAILED',
  paused: 'PAUSED',
  disconnected: 'DISCONNECTED',
  unavailable: 'UNAVAILABLE',
}

/**
 * Nhãn trạng thái trung thực riêng cho Aider CLI theo đúng vòng đời:
 * Disconnected | Not Installed | Auth Required | Model Missing | Installed | Ready | Running | Failed.
 * Tuyệt đối KHÔNG trả về `Ready` nếu chưa gọi LLM thật thành công (`llmVerified === true`).
 */
export function getAiderUiStatusLabel(snap: OfficeWorkstationSnapshot): string {
  if (!snap.agent || snap.agent.provider !== 'aider') {
    return OFFICE_STATUS_LABEL[snap.visualStatus]
  }
  if (snap.visualStatus === 'disconnected') return 'Disconnected'
  if (snap.visualStatus === 'running') return 'Running'
  if (snap.visualStatus === 'blocked') return 'Awaiting Approval'
  if (snap.visualStatus === 'failed') return 'Failed'

  switch (snap.agent.readinessState) {
    case 'not_installed':
      return 'Not Installed'
    case 'auth_required':
      return 'Auth Required'
    case 'model_unavailable':
      return 'Model Missing'
    case 'running':
      return 'Running'
    case 'failed':
      return 'Failed'
    case 'ready':
      return snap.agent.llmVerified ? 'Ready' : 'Installed'
    case 'installed':
      return 'Installed'
    default:
      if (snap.agent.authStatus === 'auth_required') return 'Auth Required'
      if (snap.agent.authStatus === 'model_unavailable') return 'Model Missing'
      return snap.agent.llmVerified ? 'Ready' : 'Installed'
  }
}

/** 11 bàn kỹ thuật chuẩn trong AI Office 3D (dãy trên 6 CLI Command, dãy dưới 5 Engineering). */
export const OFFICE_ROLE_DEFINITIONS: readonly OfficeRoleDefinition[] = [
  {
    roleId: 'manager',
    title: 'Manager',
    shortLabel: 'MGR',
    zone: 'command',
    description: 'Điều phối phân tích yêu cầu và kế hoạch kỹ thuật (qua Antigravity CLI · READ-ONLY).',
    agentId: 'cli-agy',
    expectedRuntime: 'external_cli',
    deskPosition: { x: -6.0, z: -2.4, rotationY: 0 },
  },
  {
    roleId: 'architect',
    title: 'Architect',
    shortLabel: 'ARCH',
    zone: 'command',
    description: 'Phân tích kiến trúc hệ thống, phần mềm và an toàn kỹ thuật (qua Claude Code CLI · READ-ONLY).',
    agentId: 'cli-claude',
    expectedRuntime: 'external_cli',
    deskPosition: { x: -3.6, z: -2.4, rotationY: 0 },
  },
  {
    roleId: 'opencode',
    title: 'OpenCode Engineer',
    shortLabel: 'OC',
    zone: 'command',
    description: 'Coding, Frontend, Refactor & Review qua OpenCode CLI (--agent plan READ-ONLY, khóa model *-free).',
    agentId: 'cli-opencode',
    expectedRuntime: 'external_cli',
    deskPosition: { x: -1.2, z: -2.4, rotationY: 0 },
  },
  {
    roleId: 'qwen',
    title: 'Qwen Code',
    shortLabel: 'QWEN',
    zone: 'command',
    description: 'Phân tích mã nguồn, đề xuất coding/refactor & review qua Qwen Code CLI v0.29.3 (--approval-mode plan READ-ONLY).',
    agentId: 'cli-qwen',
    expectedRuntime: 'external_cli',
    deskPosition: { x: 1.2, z: -2.4, rotationY: 0 },
  },
  {
    roleId: 'aider',
    title: 'Aider CLI',
    shortLabel: 'AIDER',
    zone: 'command',
    description: 'Phân tích mã nguồn, hỏi đáp kiến trúc & review qua Aider CLI v0.86.2 (--chat-mode ask --dry-run READ-ONLY).',
    agentId: 'cli-aider',
    expectedRuntime: 'external_cli',
    deskPosition: { x: 3.6, z: -2.4, rotationY: 0 },
  },
  {
    roleId: 'reviewer',
    title: 'Reviewer',
    shortLabel: 'REV',
    zone: 'command',
    description: 'Đánh giá mã nguồn, sơ đồ và báo cáo kỹ thuật (qua Gemini CLI · READ-ONLY).',
    agentId: 'cli-gemini',
    expectedRuntime: 'external_cli',
    deskPosition: { x: 6.0, z: -2.4, rotationY: 0 },
  },
  {
    roleId: 'developer',
    title: 'Developer',
    shortLabel: 'DEV',
    zone: 'engineering',
    description: 'Sinh firmware ESP32 từ sơ đồ mạch thật và kiểm tra tĩnh pinout Vietduino ESP32.',
    agentId: 'worker-esp32-codegen',
    expectedRuntime: 'local_engine',
    deskPosition: { x: -5.0, z: 2.2, rotationY: Math.PI },
  },
  {
    roleId: 'electronics',
    title: 'Electronics Engineer',
    shortLabel: 'ELEC',
    zone: 'engineering',
    description: 'Phân tích yêu cầu tiếng Việt, ánh xạ chân GPIO/I2C và đấu dây tự động có kiểm tra ERC.',
    agentId: 'worker-circuit-planner',
    expectedRuntime: 'local_engine',
    deskPosition: { x: -2.5, z: 2.2, rotationY: Math.PI },
  },
  {
    roleId: 'tester',
    title: 'Tester',
    shortLabel: 'QA',
    zone: 'engineering',
    description: 'Kiểm định topology mạch điện bằng bộ quy tắc ERC-001..ERC-011 trên sơ đồ hiện tại.',
    agentId: 'worker-erc-auditor',
    expectedRuntime: 'local_engine',
    deskPosition: { x: 0, z: 2.2, rotationY: Math.PI },
  },
  {
    roleId: 'engineer_3d',
    title: '3D Engineer',
    shortLabel: '3D',
    zone: 'engineering',
    description: 'Chuyên trách lắp ráp và kiểm tra va chạm 3D (chưa có Runtime Adapter tự trị độc lập).',
    agentId: null,
    expectedRuntime: 'unbound',
    deskPosition: { x: 2.5, z: 2.2, rotationY: Math.PI },
    unboundReason: 'Chưa có Runtime Adapter 3D tự động độc lập trong Phase 2 (dùng trực tiếp tab Thiết kế 3D).',
  },
  {
    roleId: 'simulation',
    title: 'Simulation Engineer',
    shortLabel: 'SIM',
    zone: 'engineering',
    description: 'Chuyên trách giải mạch MNA/SPICE và kiểm định mô phỏng (chưa có Runtime Adapter độc lập).',
    agentId: null,
    expectedRuntime: 'unbound',
    deskPosition: { x: 5.0, z: 2.2, rotationY: Math.PI },
    unboundReason: 'Chưa có Runtime Adapter giải mạch MNA/SPICE độc lập (dành cho Phase 3; mô phỏng vườn chạy ở tab Mô phỏng Vườn).',
  },
] as const

const EMPTY_METRICS: AgentMetrics = {
  completedTasks: 0,
  failedTasks: 0,
  cancelledTasks: 0,
  totalDurationMs: 0,
  lastHeartbeatAt: null,
  lastError: null,
}

/**
 * Tổng hợp trạng thái thực tế cho từng bàn làm việc trong AI Office 3D
 * trực tiếp từ `AgentRegistry` và `TaskOrchestrator` (không có số liệu giả).
 */
export function computeOfficeWorkstationStates(
  registry: AgentRegistry,
  orchestrator: TaskOrchestrator,
): OfficeWorkstationSnapshot[] {
  const allTasks = orchestrator.listTasks()

  return OFFICE_ROLE_DEFINITIONS.map((role) => {
    const agent = role.agentId ? registry.get(role.agentId) ?? null : null

    if (!agent) {
      return {
        role,
        agent: null,
        runtimeTag: 'UNBOUND',
        visualStatus: 'unavailable',
        capabilities: [],
        currentTask: null,
        blockedTasks: [],
        recentTasks: [],
        metrics: { ...EMPTY_METRICS },
        lastError: null,
        statusReason: role.unboundReason ?? 'Chưa gắn vào Runtime Agent thực tế.',
      }
    }

    const runtimeTag = agent.kind === 'local_engine' ? 'LOCAL_ENGINE' : 'EXTERNAL_CLI'

    // Lọc các task thật liên quan tới Agent này (được gán hoặc chỉ định trực tiếp)
    const relatedTasks = allTasks
      .filter(
        (task) =>
          task.assignedAgentId === agent.id ||
          (task.preferredAgentId === agent.id && !task.assignedAgentId),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))

    const currentTask =
      relatedTasks.find((t) => t.status === 'running' || t.status === 'assigned') ?? null
    const blockedTasks = relatedTasks.filter(
      (t) => t.status === 'blocked' || t.status === 'awaiting_approval',
    )
    const lastFinished =
      relatedTasks.find(
        (t) => t.status === 'completed' || t.status === 'failed' || t.status === 'cancelled',
      ) ?? null

    let visualStatus: OfficeVisualStatus
    let statusReason: string

    if (agent.status === 'disconnected') {
      visualStatus = 'disconnected'
      statusReason = agent.metrics.lastError || 'Local Runtime Bridge chưa kết nối.'
    } else if (agent.status === 'unavailable') {
      visualStatus = 'unavailable'
      statusReason = agent.metrics.lastError || 'Không tìm thấy binary CLI trên máy.'
    } else if (agent.status === 'paused') {
      visualStatus = 'paused'
      statusReason = 'Agent đang tạm dừng nhận nhiệm vụ mới.'
    } else if (agent.status === 'running' || currentTask) {
      visualStatus = 'running'
      statusReason = currentTask ? `Đang chạy: ${currentTask.title}` : 'Đang thực thi tác vụ.'
    } else if (blockedTasks.length > 0) {
      visualStatus = 'blocked'
      statusReason = blockedTasks[0].error || `Có ${blockedTasks.length} tác vụ đang chờ điều kiện/phê duyệt.`
    } else if (agent.status === 'error' || (lastFinished && lastFinished.status === 'failed')) {
      visualStatus = 'failed'
      statusReason =
        agent.metrics.lastError ||
        lastFinished?.error ||
        'Tác vụ gần nhất kết thúc với lỗi.'
    } else if (lastFinished && lastFinished.status === 'completed') {
      visualStatus = 'completed'
      statusReason = `Hoàn tất: ${lastFinished.title}`
    } else if (agent.provider === 'aider' && agent.readinessState === 'failed') {
      visualStatus = 'failed'
      statusReason = agent.note || 'Xác minh LLM thật của Aider thất bại.'
    } else {
      visualStatus = 'idle'
      statusReason =
        agent.kind === 'local_engine'
          ? 'Sẵn sàng (Local Engineering Engine).'
          : agent.provider === 'aider'
            ? agent.llmVerified && agent.readinessState === 'ready'
              ? `Ready · Đã xác minh LLM thật (${agent.defaultModel || 'model'})`
              : `Installed · Đã phát hiện model (${agent.defaultModel || '?'}) nhưng chưa xác minh LLM thật.`
            : 'Sẵn sàng (Bridge READ-ONLY đã xác minh).'
    }

    return {
      role,
      agent,
      runtimeTag,
      visualStatus,
      capabilities: [...agent.capabilities],
      currentTask,
      blockedTasks,
      recentTasks: relatedTasks.slice(0, 12),
      metrics: { ...agent.metrics },
      lastError: agent.metrics.lastError ?? (lastFinished?.status === 'failed' ? lastFinished.error ?? null : null),
      statusReason,
    }
  })
}
