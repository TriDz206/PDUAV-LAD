import type { HardwareComponent, PlacedPart, SimulationState, Wire } from '../../types/lab'
import type { AutoCircuitDesignResult } from '../autoWiringEngine'
import { validateEsp32Code } from '../codeGen'
import type { AgentRegistry } from './agentRegistry'
import {
  ArtifactStore,
  redactSecrets,
  type PatchProposal,
  type TaskArtifact,
} from './artifactStore'
import type { OfficeRoleId } from './officeRoles'
import {
  DEFAULT_MAX_RETRY_ATTEMPTS,
  classifyRuntimeFailure,
  evaluateRetryDecision,
  type RuntimeFailureKind,
} from './reliabilityPolicy'
import type { TaskOrchestrator } from './taskOrchestrator'
import type { AgentCapability, OrchestratorTask } from './types'

/* ==========================================================================
   Phase 3 · AI Project Manager & 9-Stage Autonomous Engineering Workflow
   --------------------------------------------------------------------------
   Điều phối quy trình kỹ thuật 9 bước chuẩn trên nền `AgentRegistry`,
   `TaskOrchestrator`, `ApprovalGate` và `ArtifactStore`:

   1. Requirement Analysis   (Manager / Electronics Engineer)
   2. Architecture           (Architect · cli-claude READ-ONLY)
   3. Task Planning          (Project Manager · lập DAG & kiểm tra availability)
   4. Implementation Proposal(Electronics Engineer · autowire + PatchProposal)
   5. Approval               (Cổng phê duyệt người dùng qua ApprovalGate)
   6. Implementation         (Developer · firmware.codegen từ artifact bước 4)
   7. Testing                (Tester · ERC + static check từ artifact bước 4 & 6)
   8. Review                 (Reviewer · cli-gemini READ-ONLY từ handoff)
   9. Integration Approval   (Cổng phê duyệt tích hợp cuối cùng)

   Nguyên tắc trung thực:
   - Không giả lập output khi Agent disconnected/unavailable.
   - Không tự chuyển sang Agent khác khi lỗi (tránh mất ngữ cảnh / sai quyền).
   - Mọi thay đổi file chỉ tạo dưới dạng PatchProposal artifact, chỉ duyệt
     khi người dùng chủ động xác nhận.
   ========================================================================== */

export type WorkflowStageId =
  | 'requirement_analysis'
  | 'architecture'
  | 'task_planning'
  | 'implementation_proposal'
  | 'approval'
  | 'implementation'
  | 'testing'
  | 'review'
  | 'integration_approval'

export type WorkflowStageStatus =
  | 'pending'
  | 'blocked'
  | 'awaiting_approval'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'skipped_cli_offline'
  | 'unexecutable'

export type WorkflowExecutionScope = 'full_team' | 'local_electronics'

export type WorkflowRunStatus =
  | 'planned'
  | 'running'
  | 'awaiting_approval'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface WorkflowStageNode {
  stageId: WorkflowStageId
  order: number
  label: string
  roleId: OfficeRoleId | 'project_manager' | 'human_operator'
  assignedAgentId: string | null
  runtimeKind: 'LOCAL_ENGINE' | 'EXTERNAL_CLI' | 'PROJECT_MANAGER' | 'HUMAN_GATE'
  capability: AgentCapability | 'project.plan_dag' | 'human.approval'
  dependsOn: WorkflowStageId[]
  status: WorkflowStageStatus
  taskId?: string
  approvalRequestId?: string
  artifactIds: string[]
  attempts: number
  maxAttempts: number
  failureKind?: RuntimeFailureKind
  error?: string
  note: string
  startedAt?: string
  finishedAt?: string
}

export interface ProjectBriefAnalysis {
  goal: string
  scopeSummary: string
  constraints: string[]
  requiresElectronics: boolean
  requiresFirmware: boolean
  requiresExternalCliReview: boolean
  missingCapabilities: string[]
}

export interface WorkflowRunSnapshot {
  id: string
  request: string
  scope: WorkflowExecutionScope
  status: WorkflowRunStatus
  analysis: ProjectBriefAnalysis
  collaborationDisclosure: string
  stages: WorkflowStageNode[]
  unexecutableStages: Array<{ stageId: WorkflowStageId; reason: string }>
  artifacts: TaskArtifact[]
  patchProposals: PatchProposal[]
  createdAt: string
  updatedAt: string
}

export interface CreateWorkflowInput {
  request: string
  scope?: WorkflowExecutionScope
  catalog: HardwareComponent[]
  currentParts: PlacedPart[]
  currentWires: Wire[]
  sim: SimulationState
  maxAttemptsPerStage?: number
}

interface InternalWorkflowRun {
  id: string
  request: string
  scope: WorkflowExecutionScope
  status: WorkflowRunStatus
  analysis: ProjectBriefAnalysis
  stages: WorkflowStageNode[]
  catalog: HardwareComponent[]
  currentParts: PlacedPart[]
  currentWires: Wire[]
  sim: SimulationState
  createdAt: string
  updatedAt: string
  activeExecution: Promise<void> | null
  cancelled: boolean
}

const COLLABORATION_DISCLOSURE =
  'Phối hợp đa Agent được điều phối thông qua Task Artifacts & Event Bus của Orchestrator; các External CLI (agy, claude, gemini) là tiến trình READ-ONLY độc lập nhận ngữ cảnh bàn giao đã che secret, không giả lập trao đổi ngầm giữa các CLI.'

function cloneStage(stage: WorkflowStageNode): WorkflowStageNode {
  return {
    ...stage,
    dependsOn: [...stage.dependsOn],
    artifactIds: [...stage.artifactIds],
  }
}

function analyzeProjectBrief(
  rawRequest: string,
  scope: WorkflowExecutionScope,
  registry: AgentRegistry,
): ProjectBriefAnalysis {
  const clean = redactSecrets(rawRequest.trim())
  const lower = clean.toLowerCase()

  const requiresElectronics =
    /esp32|bh1750|dht22|lcd|led|relay|ldr|rtc|mạch|mach|cảm biến|cam bien|sơ đồ|so do|đấu dây|dau day/.test(
      lower,
    ) || scope === 'local_electronics'

  const requiresFirmware =
    requiresElectronics || /code|firmware|arduino|ino|gpio|i2c|lập trình|lap trinh/.test(lower)

  const requiresExternalCliReview = scope === 'full_team'

  const constraints = [
    'Local Runtime Bridge mặc định READ-ONLY / ANALYSIS.',
    'Mọi thay đổi file chỉ sinh dưới dạng PatchProposal artifact và yêu cầu xác nhận người dùng.',
    'Không giả lập kết quả khi Agent disconnected hoặc unavailable.',
  ]

  const missingCapabilities: string[] = []
  for (const agentId of ['cli-agy', 'cli-claude', 'cli-gemini']) {
    const rec = registry.get(agentId)
    if (!rec || rec.status === 'disconnected' || rec.status === 'unavailable') {
      missingCapabilities.push(
        `${agentId} (${rec?.provider ?? 'cli'}): ${rec?.status ?? 'missing'}`,
      )
    }
  }

  return {
    goal: clean || 'Chưa có mô tả mục tiêu dự án.',
    scopeSummary:
      scope === 'full_team'
        ? 'Quy trình 9 bước đầy đủ (LOCAL_ENGINE + EXTERNAL_CLI agy/claude/gemini qua Bridge READ-ONLY).'
        : 'Quy trình kỹ thuật điện tử cục bộ (LOCAL_ENGINE thật; bỏ qua minh bạch các bước CLI khi Bridge offline).',
    constraints,
    requiresElectronics,
    requiresFirmware,
    requiresExternalCliReview,
    missingCapabilities,
  }
}

export class EngineeringWorkflowManager {
  readonly registry: AgentRegistry
  readonly orchestrator: TaskOrchestrator
  readonly artifacts: ArtifactStore

  private readonly runs = new Map<string, InternalWorkflowRun>()
  private readonly listeners = new Set<() => void>()
  private seq = 0

  constructor(params: {
    registry: AgentRegistry
    orchestrator: TaskOrchestrator
    artifacts?: ArtifactStore
  }) {
    this.registry = params.registry
    this.orchestrator = params.orchestrator
    this.artifacts = params.artifacts ?? new ArtifactStore()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }

  private buildSnapshot(run: InternalWorkflowRun): WorkflowRunSnapshot {
    const artifacts = this.artifacts.listByWorkflow(run.id)
    const patchProposals = artifacts.flatMap((a) => a.patchProposals.map((p) => ({ ...p })))
    const unexecutableStages = run.stages
      .filter(
        (s) =>
          s.status === 'unexecutable' ||
          s.status === 'skipped_cli_offline' ||
          (s.status === 'blocked' && s.failureKind === 'bridge_offline'),
      )
      .map((s) => ({ stageId: s.stageId, reason: s.error || s.note }))

    return {
      id: run.id,
      request: run.request,
      scope: run.scope,
      status: run.status,
      analysis: {
        ...run.analysis,
        constraints: [...run.analysis.constraints],
        missingCapabilities: [...run.analysis.missingCapabilities],
      },
      collaborationDisclosure: COLLABORATION_DISCLOSURE,
      stages: run.stages.map(cloneStage),
      unexecutableStages,
      artifacts,
      patchProposals,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
    }
  }

  listWorkflows(): WorkflowRunSnapshot[] {
    return Array.from(this.runs.values())
      .map((run) => this.buildSnapshot(run))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  getWorkflow(workflowId: string): WorkflowRunSnapshot | undefined {
    const run = this.runs.get(workflowId)
    return run ? this.buildSnapshot(run) : undefined
  }

  /**
   * Tạo kế hoạch workflow 9 giai đoạn với dependency DAG rõ ràng và kiểm tra
   * khả năng thực thi thực tế của từng Agent theo `AgentRegistry`.
   */
  createWorkflow(input: CreateWorkflowInput): WorkflowRunSnapshot {
    const cleanRequest = redactSecrets(input.request.trim())
    if (!cleanRequest) {
      throw new Error('Hãy nhập yêu cầu dự án trước khi tạo workflow.')
    }

    const scope: WorkflowExecutionScope = input.scope ?? 'full_team'
    const maxAttempts = Math.max(1, Math.min(3, input.maxAttemptsPerStage ?? DEFAULT_MAX_RETRY_ATTEMPTS))
    const analysis = analyzeProjectBrief(cleanRequest, scope, this.registry)

    this.seq += 1
    const id = `wf_${this.seq}`
    const now = new Date().toISOString()

    const isCliReady = (agentId: string): boolean => {
      const rec = this.registry.get(agentId)
      return Boolean(rec && (rec.status === 'idle' || rec.status === 'running'))
    }

    const agyReady = isCliReady('cli-agy')
    const claudeReady = isCliReady('cli-claude')
    const geminiReady = isCliReady('cli-gemini')

    const stages: WorkflowStageNode[] = [
      {
        stageId: 'requirement_analysis',
        order: 1,
        label: '1. Requirement Analysis',
        roleId: scope === 'full_team' && agyReady ? 'manager' : 'electronics',
        assignedAgentId:
          scope === 'full_team' ? 'cli-agy' : 'worker-circuit-planner',
        runtimeKind: scope === 'full_team' ? 'EXTERNAL_CLI' : 'LOCAL_ENGINE',
        capability: scope === 'full_team' ? 'analysis.read_only' : 'circuit.plan',
        dependsOn: [],
        status: 'pending',
        artifactIds: [],
        attempts: 0,
        maxAttempts,
        note:
          scope === 'full_team'
            ? agyReady
              ? 'Manager (cli-agy · READ-ONLY) phân tích yêu cầu dự án.'
              : 'Thiếu cli-agy (Bridge offline) — stage sẽ dừng ở trạng thái blocked cho tới khi kết nối Bridge.'
            : 'Electronics Engineer (LOCAL_ENGINE) phân tích yêu cầu mạch từ catalog thật.',
      },
      {
        stageId: 'architecture',
        order: 2,
        label: '2. Architecture',
        roleId: 'architect',
        assignedAgentId: 'cli-claude',
        runtimeKind: 'EXTERNAL_CLI',
        capability: 'analysis.read_only',
        dependsOn: ['requirement_analysis'],
        status: 'pending',
        artifactIds: [],
        attempts: 0,
        maxAttempts,
        note: claudeReady
          ? 'Architect (cli-claude · READ-ONLY) đánh giá kiến trúc và ràng buộc kỹ thuật.'
          : scope === 'local_electronics'
            ? 'Claude CLI đang disconnected — sẽ ghi nhận bỏ qua minh bạch (không giả lập kiến trúc CLI).'
            : 'Thiếu cli-claude (Bridge offline) — không thể thực thi Architecture bằng CLI.',
      },
      {
        stageId: 'task_planning',
        order: 3,
        label: '3. Task Planning',
        roleId: 'project_manager',
        assignedAgentId: null,
        runtimeKind: 'PROJECT_MANAGER',
        capability: 'project.plan_dag',
        dependsOn: ['requirement_analysis', 'architecture'],
        status: 'pending',
        artifactIds: [],
        attempts: 0,
        maxAttempts: 1,
        note: 'AI Project Manager lập DAG công việc và kiểm tra availability từng Agent.',
      },
      {
        stageId: 'implementation_proposal',
        order: 4,
        label: '4. Implementation Proposal',
        roleId: 'electronics',
        assignedAgentId: 'worker-circuit-planner',
        runtimeKind: 'LOCAL_ENGINE',
        capability: 'circuit.autowire',
        dependsOn: ['task_planning'],
        status: 'pending',
        artifactIds: [],
        attempts: 0,
        maxAttempts,
        note: 'Electronics Engineer tạo sơ đồ đấu dây thật + PatchProposal artifact (không tự ghi file).',
      },
      {
        stageId: 'approval',
        order: 5,
        label: '5. Approval',
        roleId: 'human_operator',
        assignedAgentId: null,
        runtimeKind: 'HUMAN_GATE',
        capability: 'human.approval',
        dependsOn: ['implementation_proposal'],
        status: 'pending',
        artifactIds: [],
        attempts: 0,
        maxAttempts: 1,
        note: 'Bắt buộc người dùng xem xét Proposal & phê duyệt trước khi sang Implementation.',
      },
      {
        stageId: 'implementation',
        order: 6,
        label: '6. Implementation',
        roleId: 'developer',
        assignedAgentId: 'worker-esp32-codegen',
        runtimeKind: 'LOCAL_ENGINE',
        capability: 'firmware.codegen',
        dependsOn: ['approval'],
        status: 'pending',
        artifactIds: [],
        attempts: 0,
        maxAttempts,
        note: 'Developer nhận artifact sơ đồ từ bước 4 để sinh firmware ESP32 + PatchProposal artifact.',
      },
      {
        stageId: 'testing',
        order: 7,
        label: '7. Testing',
        roleId: 'tester',
        assignedAgentId: 'worker-erc-auditor',
        runtimeKind: 'LOCAL_ENGINE',
        capability: 'circuit.erc',
        dependsOn: ['implementation'],
        status: 'pending',
        artifactIds: [],
        attempts: 0,
        maxAttempts,
        note: 'Tester chạy ERC-001..011 trên artifact sơ đồ bước 4 và kiểm tra tĩnh code bước 6.',
      },
      {
        stageId: 'review',
        order: 8,
        label: '8. Review',
        roleId: 'reviewer',
        assignedAgentId: 'cli-gemini',
        runtimeKind: 'EXTERNAL_CLI',
        capability: 'analysis.read_only',
        dependsOn: ['testing'],
        status: 'pending',
        artifactIds: [],
        attempts: 0,
        maxAttempts,
        note: geminiReady
          ? 'Reviewer (cli-gemini · READ-ONLY) rà soát handoff artifacts từ các bước trước.'
          : scope === 'local_electronics'
            ? 'Gemini CLI đang disconnected — ghi nhận bỏ qua minh bạch (không giả lập review).'
            : 'Thiếu cli-gemini (Bridge offline) — dừng ở blocked cho tới khi Bridge kết nối.',
      },
      {
        stageId: 'integration_approval',
        order: 9,
        label: '9. Integration Approval',
        roleId: 'human_operator',
        assignedAgentId: null,
        runtimeKind: 'HUMAN_GATE',
        capability: 'human.approval',
        dependsOn: ['review'],
        status: 'pending',
        artifactIds: [],
        attempts: 0,
        maxAttempts: 1,
        note: 'Người dùng xác nhận cuối cùng để phê duyệt PatchProposals và tích hợp vào PDUAV-LAB.',
      },
    ]

    const run: InternalWorkflowRun = {
      id,
      request: cleanRequest,
      scope,
      status: 'planned',
      analysis,
      stages,
      catalog: input.catalog,
      currentParts: input.currentParts,
      currentWires: input.currentWires,
      sim: input.sim,
      createdAt: now,
      updatedAt: now,
      activeExecution: null,
      cancelled: false,
    }

    this.runs.set(id, run)
    this.notify()
    return this.buildSnapshot(run)
  }

  /** Bắt đầu hoặc tiếp tục chạy workflow từ giai đoạn chưa hoàn tất đầu tiên. */
  async startWorkflow(workflowId: string): Promise<WorkflowRunSnapshot> {
    const run = this.runs.get(workflowId)
    if (!run) throw new Error(`Không tìm thấy workflow "${workflowId}".`)
    if (run.activeExecution) {
      await run.activeExecution
      return this.buildSnapshot(run)
    }

    run.cancelled = false
    run.status = 'running'
    run.updatedAt = new Date().toISOString()
    this.notify()

    const exec = this.driveWorkflow(run).finally(() => {
      run.activeExecution = null
      run.updatedAt = new Date().toISOString()
      this.notify()
    })
    run.activeExecution = exec
    await exec
    return this.buildSnapshot(run)
  }

  /**
   * Resume an toàn sau khi kết nối lại Bridge hoặc khắc phục lỗi:
   * Giữ nguyên mọi stage đã `completed` cùng artifacts, chỉ reset các stage
   * đang `blocked` / `failed` / `cancelled` / `unexecutable` về `pending` và chạy tiếp.
   */
  async resumeWorkflow(workflowId: string): Promise<WorkflowRunSnapshot> {
    const run = this.runs.get(workflowId)
    if (!run) throw new Error(`Không tìm thấy workflow "${workflowId}".`)
    if (run.activeExecution) {
      await run.activeExecution
      return this.buildSnapshot(run)
    }

    for (const stage of run.stages) {
      if (
        stage.status === 'blocked' ||
        stage.status === 'failed' ||
        stage.status === 'cancelled' ||
        stage.status === 'unexecutable'
      ) {
        stage.status = 'pending'
        stage.error = undefined
        stage.failureKind = undefined
      }
    }
    return this.startWorkflow(workflowId)
  }

  /** Phê duyệt một cổng Human Gate (`approval` hoặc `integration_approval`) và chạy tiếp. */
  async approveGate(
    workflowId: string,
    stageId: 'approval' | 'integration_approval',
    decidedBy: string,
    reason?: string,
  ): Promise<WorkflowRunSnapshot> {
    const run = this.runs.get(workflowId)
    if (!run) throw new Error(`Không tìm thấy workflow "${workflowId}".`)
    const stage = run.stages.find((s) => s.stageId === stageId)
    if (!stage || stage.status !== 'awaiting_approval' || !stage.approvalRequestId) {
      throw new Error(`Stage "${stageId}" không ở trạng thái chờ phê duyệt.`)
    }

    const decided = this.orchestrator.approvalGate.approve(
      stage.approvalRequestId,
      decidedBy,
      reason,
    )
    if (!decided) {
      throw new Error(`Không thể phê duyệt yêu cầu ${stage.approvalRequestId}.`)
    }

    stage.status = 'completed'
    stage.finishedAt = new Date().toISOString()
    stage.note = `Đã phê duyệt bởi ${decidedBy}${reason ? `: ${reason}` : ''}.`

    if (stageId === 'integration_approval') {
      this.artifacts.approvePatchesForWorkflow(run.id, decidedBy)
    }

    const artifact = this.artifacts.publish({
      workflowId: run.id,
      stageId,
      producedByRoleId: 'human_operator',
      producedByAgentId: null,
      source: 'HUMAN_APPROVAL',
      kind: 'integration_decision',
      title: stageId === 'approval' ? 'Phê duyệt triển khai (Stage 5)' : 'Phê duyệt tích hợp (Stage 9)',
      summary: `Người dùng ${decidedBy} đã phê duyệt cổng ${stageId}.`,
      content: `approvalRequestId=${decided.id}\nactor=${decidedBy}\ndecision=approved\nreason=${reason ?? ''}`,
    })
    stage.artifactIds.push(artifact.id)
    run.updatedAt = new Date().toISOString()
    this.notify()

    if (stageId === 'integration_approval') {
      run.status = 'completed'
      this.notify()
      return this.buildSnapshot(run)
    }

    return this.startWorkflow(workflowId)
  }

  /** Từ chối một cổng Human Gate → dừng an toàn workflow ở `cancelled`, không áp dụng patch. */
  rejectGate(
    workflowId: string,
    stageId: 'approval' | 'integration_approval',
    decidedBy: string,
    reason?: string,
  ): WorkflowRunSnapshot {
    const run = this.runs.get(workflowId)
    if (!run) throw new Error(`Không tìm thấy workflow "${workflowId}".`)
    const stage = run.stages.find((s) => s.stageId === stageId)
    if (!stage || stage.status !== 'awaiting_approval' || !stage.approvalRequestId) {
      throw new Error(`Stage "${stageId}" không ở trạng thái chờ phê duyệt.`)
    }

    this.orchestrator.approvalGate.reject(stage.approvalRequestId, decidedBy, reason)
    stage.status = 'cancelled'
    stage.error = reason || `Người dùng ${decidedBy} đã từ chối phê duyệt.`
    stage.finishedAt = new Date().toISOString()

    for (const s of run.stages) {
      if (s.order > stage.order && s.status === 'pending') {
        s.status = 'cancelled'
        s.error = `Hủy do cổng ${stageId} bị từ chối.`
      }
    }
    run.status = 'cancelled'
    run.updatedAt = new Date().toISOString()
    this.notify()
    return this.buildSnapshot(run)
  }

  /** Hủy toàn bộ workflow và tiến trình con đang chạy (nếu có). */
  async cancelWorkflow(workflowId: string): Promise<WorkflowRunSnapshot> {
    const run = this.runs.get(workflowId)
    if (!run) throw new Error(`Không tìm thấy workflow "${workflowId}".`)
    run.cancelled = true

    for (const stage of run.stages) {
      if (stage.status === 'running' && stage.taskId) {
        await this.orchestrator.cancelTask(stage.taskId)
      }
      if (
        stage.status === 'pending' ||
        stage.status === 'blocked' ||
        stage.status === 'awaiting_approval' ||
        stage.status === 'running'
      ) {
        stage.status = 'cancelled'
        stage.error = 'Workflow đã bị người dùng hủy.'
        stage.finishedAt = new Date().toISOString()
      }
    }
    run.status = 'cancelled'
    run.updatedAt = new Date().toISOString()
    this.notify()
    return this.buildSnapshot(run)
  }

  /** Chờ workflow dừng ở trạng thái nghỉ (`completed`, `awaiting_approval`, `blocked`, `failed`, `cancelled`). */
  async waitForWorkflow(workflowId: string): Promise<WorkflowRunSnapshot> {
    const run = this.runs.get(workflowId)
    if (!run) throw new Error(`Không tìm thấy workflow "${workflowId}".`)
    if (run.activeExecution) {
      await run.activeExecution
    }
    return this.buildSnapshot(run)
  }

  private async driveWorkflow(run: InternalWorkflowRun): Promise<void> {
    for (const stage of run.stages) {
      if (run.cancelled) {
        run.status = 'cancelled'
        return
      }
      if (stage.status === 'completed' || stage.status === 'skipped_cli_offline') {
        continue
      }
      if (stage.status === 'awaiting_approval') {
        run.status = 'awaiting_approval'
        return
      }

      // Kiểm tra các stage phụ thuộc trong DAG
      const unmetDep = stage.dependsOn.find((depId) => {
        const dep = run.stages.find((s) => s.stageId === depId)
        return dep && dep.status !== 'completed' && dep.status !== 'skipped_cli_offline'
      })
      if (unmetDep) {
        stage.status = 'blocked'
        stage.error = `Chờ phụ thuộc "${unmetDep}" hoàn tất.`
        run.status = 'blocked'
        return
      }

      // 1) Human Approval Gates (Stage 5 & Stage 9)
      if (stage.runtimeKind === 'HUMAN_GATE') {
        const proposalArtifacts = this.artifacts.listByWorkflow(run.id)
        const patchPaths = proposalArtifacts.flatMap((a) =>
          a.patchProposals.map((p) => p.targetPath),
        )
        const approvalRes = this.orchestrator.approvalGate.requestApproval({
          taskId: `${run.id}:${stage.stageId}`,
          action: stage.stageId === 'integration_approval' ? 'file_write' : 'circuit_apply',
          summary:
            stage.stageId === 'approval'
              ? `Phê duyệt Implementation Proposal cho "${run.request.slice(0, 60)}"`
              : `Phê duyệt tích hợp Patch & kết quả kiểm thử cho "${run.request.slice(0, 60)}"`,
          targetPaths:
            patchPaths.length > 0 ? patchPaths : ['src/workspace/circuit.pduav.json'],
        })
        if (!approvalRes.ok) {
          stage.status = 'failed'
          stage.error = approvalRes.error
          run.status = 'failed'
          return
        }
        stage.approvalRequestId = approvalRes.request.id
        stage.status = 'awaiting_approval'
        stage.startedAt = new Date().toISOString()
        run.status = 'awaiting_approval'
        this.notify()
        return
      }

      // 2) Stage 3: Task Planning (AI Project Manager lập DAG & báo cáo availability thật)
      if (stage.stageId === 'task_planning') {
        stage.status = 'running'
        stage.startedAt = new Date().toISOString()
        stage.attempts += 1
        this.notify()

        const availabilityLines = run.stages.map((s) => {
          if (!s.assignedAgentId) return `- ${s.label}: ${s.runtimeKind}`
          const rec = this.registry.get(s.assignedAgentId)
          return `- ${s.label}: ${s.assignedAgentId} [${rec?.status ?? 'missing'}]`
        })
        const dagLines = run.stages.map(
          (s) => `${s.stageId} <- [${s.dependsOn.join(', ') || 'START'}]`,
        )

        const artifact = this.artifacts.publish({
          workflowId: run.id,
          stageId: stage.stageId,
          producedByRoleId: 'project_manager',
          producedByAgentId: null,
          source: 'PROJECT_MANAGER',
          kind: 'task_dag',
          title: 'Kế hoạch DAG & Kiểm tra Agent Availability',
          summary: `Đã lập DAG 9 giai đoạn · ${run.analysis.missingCapabilities.length} CLI đang offline.`,
          content: `DAG:\n${dagLines.join('\n')}\n\nAgent Availability:\n${availabilityLines.join('\n')}`,
          data: { dag: dagLines, availability: availabilityLines },
        })
        stage.artifactIds.push(artifact.id)
        stage.status = 'completed'
        stage.finishedAt = new Date().toISOString()
        this.notify()
        continue
      }

      // 3) Kiểm tra tính sẵn sàng thực tế của Agent được gán (KHÔNG fallback sang Agent khác!)
      if (!stage.assignedAgentId) {
        stage.status = 'unexecutable'
        stage.error = 'Stage không có Agent được gán.'
        run.status = 'blocked'
        return
      }

      const assignedRecord = this.registry.get(stage.assignedAgentId)
      const isAvailable =
        assignedRecord &&
        (assignedRecord.status === 'idle' || assignedRecord.status === 'running')

      if (!isAvailable) {
        if (stage.runtimeKind === 'EXTERNAL_CLI' && run.scope === 'local_electronics') {
          stage.status = 'skipped_cli_offline'
          stage.note = `${stage.assignedAgentId} đang ${assignedRecord?.status ?? 'unavailable'} — bỏ qua minh bạch trong chế độ local_electronics (không tạo kết quả giả).`
          stage.finishedAt = new Date().toISOString()
          this.notify()
          continue
        }

        stage.status = 'blocked'
        stage.failureKind = 'bridge_offline'
        stage.error = `Agent "${stage.assignedAgentId}" đang ở trạng thái "${assignedRecord?.status ?? 'missing'}". Không tự chuyển Agent khác và không giả lập kết quả.`
        run.status = 'blocked'
        this.notify()
        return
      }

      // 4) Chạy thật qua Phase 1A TaskOrchestrator với retry có giới hạn chặt
      const ok = await this.executeStageWithBoundedRetry(run, stage)
      if (!ok) {
        return
      }
    }

    if (run.stages.every((s) => s.status === 'completed' || s.status === 'skipped_cli_offline')) {
      run.status = 'completed'
    }
  }

  private async executeStageWithBoundedRetry(
    run: InternalWorkflowRun,
    stage: WorkflowStageNode,
  ): Promise<boolean> {
    while (stage.attempts < stage.maxAttempts) {
      if (run.cancelled) {
        stage.status = 'cancelled'
        run.status = 'cancelled'
        return false
      }

      stage.attempts += 1
      stage.status = 'running'
      stage.error = undefined
      stage.failureKind = undefined
      stage.startedAt = stage.startedAt ?? new Date().toISOString()
      this.notify()

      const payload = this.buildStagePayload(run, stage)
      const taskId = `${run.id}_${stage.stageId}_a${stage.attempts}`
      stage.taskId = taskId

      let submitted: OrchestratorTask
      try {
        submitted = this.orchestrator.submitTask({
          id: taskId,
          title: `[${run.id}] ${stage.label}`,
          capability: stage.capability as AgentCapability,
          preferredAgentId: stage.assignedAgentId ?? undefined,
          priority: 'high',
          userInitiated: true,
          payload,
        })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        stage.status = 'failed'
        stage.failureKind = 'invalid_input'
        stage.error = message
        run.status = 'failed'
        return false
      }

      const finalTask = await this.orchestrator.waitForTask(submitted.id)
      if (run.cancelled || finalTask.status === 'cancelled') {
        stage.status = 'cancelled'
        stage.failureKind = 'cancelled'
        stage.error = finalTask.error ?? 'Tác vụ đã bị hủy.'
        stage.finishedAt = new Date().toISOString()
        run.status = 'cancelled'
        return false
      }

      if (finalTask.status === 'blocked') {
        stage.status = 'blocked'
        stage.failureKind = 'bridge_offline'
        stage.error = finalTask.error ?? 'Agent không khả dụng khi thực thi.'
        run.status = 'blocked'
        return false
      }

      if (finalTask.status === 'completed' && finalTask.output) {
        const published = this.publishStageArtifact(run, stage, finalTask)
        stage.artifactIds.push(published.id)
        stage.status = 'completed'
        stage.finishedAt = new Date().toISOString()
        this.notify()
        return true
      }

      // Phân loại lỗi thật & quyết định retry có giới hạn
      const errMsg = finalTask.error || 'Tác vụ thất bại không rõ nguyên nhân.'
      const classification = classifyRuntimeFailure(errMsg, finalTask.output?.exitCode)
      const decision = evaluateRetryDecision(classification, stage.attempts, stage.maxAttempts)
      stage.failureKind = classification.kind
      stage.error = `${errMsg} (${decision.reason})`
      this.notify()

      if (!decision.shouldRetry) {
        stage.status = classification.kind === 'bridge_offline' ? 'blocked' : 'failed'
        stage.finishedAt = new Date().toISOString()
        run.status = stage.status === 'blocked' ? 'blocked' : 'failed'
        return false
      }

      if (decision.backoffMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, decision.backoffMs))
      }
    }

    stage.status = 'failed'
    stage.finishedAt = new Date().toISOString()
    run.status = 'failed'
    return false
  }

  private buildStagePayload(
    run: InternalWorkflowRun,
    stage: WorkflowStageNode,
  ): Record<string, unknown> {
    const handoff = this.artifacts.buildHandoffSummary(run.id, stage.dependsOn)
    const proposalArtifact = this.artifacts.getLatestForStage(run.id, 'implementation_proposal')
    const proposalDesign = proposalArtifact?.data as AutoCircuitDesignResult | undefined
    const effectiveParts = proposalDesign?.wiring.parts ?? run.currentParts
    const effectiveWires = proposalDesign?.wiring.wires ?? run.currentWires

    if (stage.capability === 'circuit.plan' || stage.capability === 'circuit.autowire') {
      return {
        request: run.request,
        catalog: run.catalog,
      }
    }

    if (stage.capability === 'firmware.codegen') {
      return {
        parts: effectiveParts,
        wires: effectiveWires,
        sim: run.sim,
      }
    }

    if (stage.capability === 'circuit.erc') {
      return {
        catalog: run.catalog,
        parts: effectiveParts,
        wires: effectiveWires,
      }
    }

    // External CLI READ-ONLY prompt kèm handoff artifact đã che secret
    const roleInstruction =
      stage.stageId === 'requirement_analysis'
        ? 'Phân tích mục tiêu, phạm vi, yêu cầu kỹ thuật và rủi ro cho dự án sau (chỉ đọc, không sửa file).'
        : stage.stageId === 'architecture'
          ? 'Đề xuất kiến trúc phần cứng/phần mềm dựa trên yêu cầu và ngữ cảnh artifact bên dưới (chỉ đọc, không sửa file).'
          : 'Đánh giá thiết kế mạch, firmware và báo cáo kiểm thử ERC bên dưới; chỉ ra lỗi hoặc rủi ro tích hợp (chỉ đọc, không sửa file).'

    return {
      prompt: `${roleInstruction}\n\nYêu cầu dự án: ${run.request}${handoff ? `\n\nNgữ cảnh Artifact bàn giao:\n${handoff}` : ''}`,
    }
  }

  private publishStageArtifact(
    run: InternalWorkflowRun,
    stage: WorkflowStageNode,
    task: OrchestratorTask,
  ): TaskArtifact {
    const output = task.output!
    const source = output.source

    if (stage.stageId === 'implementation_proposal' && output.data) {
      const design = output.data as AutoCircuitDesignResult
      const circuitPreview = JSON.stringify(
        {
          parts: design.wiring.parts.map((p) => ({ id: p.id, type: p.type, name: p.name })),
          wires: design.wiring.wires.map((w) => ({
            id: w.id,
            a: `${w.a.partId}.${w.a.pinId ?? w.a.holeId}`,
            b: `${w.b.partId}.${w.b.pinId ?? w.b.holeId}`,
          })),
          ercSummary: design.wiring.ercSummary,
        },
        null,
        2,
      )
      return this.artifacts.publish({
        workflowId: run.id,
        stageId: stage.stageId,
        taskId: task.id,
        producedByRoleId: stage.roleId,
        producedByAgentId: stage.assignedAgentId,
        source,
        kind: 'circuit_design',
        title: 'Đề xuất Sơ đồ Mạch & Đấu dây Tự động',
        summary: output.summary,
        content: circuitPreview,
        data: design,
        patchProposals: [
          {
            targetPath: 'src/workspace/circuit.pduav.json',
            action: 'modify',
            summary: `Cập nhật sơ đồ gồm ${design.wiring.parts.length} linh kiện và ${design.wiring.wires.length} dây nối`,
            preview: circuitPreview,
          },
        ],
      })
    }

    if (stage.stageId === 'implementation' && output.data) {
      const codeData = output.data as { code: string; diagnostics: unknown[] }
      return this.artifacts.publish({
        workflowId: run.id,
        stageId: stage.stageId,
        taskId: task.id,
        producedByRoleId: stage.roleId,
        producedByAgentId: stage.assignedAgentId,
        source,
        kind: 'firmware_code',
        title: 'Đề xuất Firmware ESP32 (từ sơ đồ đã duyệt)',
        summary: output.summary,
        content: codeData.code,
        data: codeData,
        patchProposals: [
          {
            targetPath: 'src/workspace/firmware_esp32.ino',
            action: 'modify',
            summary: `Sinh firmware ESP32 (${codeData.code.split('\n').length} dòng)`,
            preview: codeData.code,
          },
        ],
      })
    }

    if (stage.stageId === 'testing' && output.data) {
      const ercData = output.data as { issues: unknown[]; errors: number; warnings: number }
      const implArt = this.artifacts.getLatestForStage(run.id, 'implementation')
      const implCode = (implArt?.data as { code?: string } | undefined)?.code
      const codeDiags = implCode ? validateEsp32Code(implCode) : []
      const codeErrors = codeDiags.filter((d) => d.severity === 'error').length
      const reportText = [
        `ERC Errors: ${ercData.errors}`,
        `ERC Warnings: ${ercData.warnings}`,
        `Code Static Errors: ${codeErrors}`,
        ...codeDiags.map((d) => `- [${d.severity}] ${d.message}`),
      ].join('\n')

      return this.artifacts.publish({
        workflowId: run.id,
        stageId: stage.stageId,
        taskId: task.id,
        producedByRoleId: stage.roleId,
        producedByAgentId: stage.assignedAgentId,
        source,
        kind: 'test_report',
        title: 'Báo cáo Kiểm thử ERC & Phân tích Tĩnh Firmware',
        summary: `ERC: ${ercData.errors} lỗi, ${ercData.warnings} cảnh báo · Code: ${codeErrors} lỗi tĩnh.`,
        content: reportText,
        data: { ...ercData, codeDiags, codeErrors },
      })
    }

    const kind =
      stage.stageId === 'requirement_analysis'
        ? 'requirement_spec'
        : stage.stageId === 'architecture'
          ? 'architecture_doc'
          : 'review_report'

    return this.artifacts.publish({
      workflowId: run.id,
      stageId: stage.stageId,
      taskId: task.id,
      producedByRoleId: stage.roleId,
      producedByAgentId: stage.assignedAgentId,
      source,
      kind,
      title: stage.label,
      summary: output.summary,
      content: output.stdout || output.summary,
      data: output.data,
    })
  }
}
