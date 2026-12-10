import { AgentRegistry } from './agentRegistry'
import { ApprovalGate } from './approvalGate'
import type {
  AgentRecord,
  AgentRuntimeAdapter,
  ApprovalRequest,
  OrchestratorEvent,
  OrchestratorEventType,
  OrchestratorTask,
  RuntimeHealth,
  TaskPriority,
  TaskSubmission,
} from './types'

/* ==========================================================================
   Phase 1A · Task Orchestrator
   --------------------------------------------------------------------------
   Điều phối tác vụ thật giữa `AgentRegistry`, `ApprovalGate` và các
   `AgentRuntimeAdapter`:
   - Hàng đợi ưu tiên (critical > high > normal > low) + phụ thuộc DAG.
   - Cơ chế xin xác nhận bắt buộc (`awaiting_approval`) cho mọi thao tác ghi.
   - Chặn External CLI nếu không do người dùng chủ động giao hoặc Bridge chưa
     xác minh trạng thái thật (không fallback sang mock).
   - Hủy tác vụ thật qua AbortController + adapter.cancel().
   ========================================================================== */

const PRIORITY_RANK: Record<TaskPriority, number> = {
  critical: 0,
  high: 1,
  normal: 2,
  low: 3,
}

type EventListener = (event: OrchestratorEvent) => void

function cloneTask(task: OrchestratorTask): OrchestratorTask {
  return {
    ...task,
    dependsOn: [...task.dependsOn],
    targetPaths: [...task.targetPaths],
    logs: task.logs.map((log) => ({ ...log })),
    output: task.output ? { ...task.output } : undefined,
  }
}

export interface TaskOrchestratorOptions {
  registry?: AgentRegistry
  approvalGate?: ApprovalGate
  adapters?: AgentRuntimeAdapter[]
  maxEventHistory?: number
}

export class TaskOrchestrator {
  readonly registry: AgentRegistry
  readonly approvalGate: ApprovalGate

  private readonly adapters = new Map<string, AgentRuntimeAdapter>()
  private readonly tasks = new Map<string, OrchestratorTask>()
  private readonly controllers = new Map<string, AbortController>()
  private readonly runningPromises = new Map<string, Promise<void>>()
  private readonly listeners = new Set<EventListener>()
  private readonly events: OrchestratorEvent[] = []
  private readonly maxEventHistory: number
  private eventSeq = 0
  private taskSeq = 0

  constructor(options: TaskOrchestratorOptions = {}) {
    this.registry = options.registry ?? new AgentRegistry()
    this.approvalGate = options.approvalGate ?? new ApprovalGate()
    this.maxEventHistory = options.maxEventHistory ?? 300
    for (const adapter of options.adapters ?? []) {
      this.registerAdapter(adapter)
    }
  }

  registerAdapter(adapter: AgentRuntimeAdapter): void {
    this.adapters.set(adapter.id, adapter)
  }

  getAdapter(adapterId: string): AgentRuntimeAdapter | undefined {
    return this.adapters.get(adapterId)
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getEvents(): OrchestratorEvent[] {
    return this.events.map((e) => ({ ...e }))
  }

  private emit(
    type: OrchestratorEventType,
    message: string,
    extra: { agentId?: string; taskId?: string; approvalId?: string; detail?: unknown } = {},
  ): void {
    this.eventSeq += 1
    const event: OrchestratorEvent = {
      seq: this.eventSeq,
      timestamp: new Date().toISOString(),
      type,
      message,
      ...extra,
    }
    this.events.push(event)
    if (this.events.length > this.maxEventHistory) {
      this.events.splice(0, this.events.length - this.maxEventHistory)
    }
    for (const listener of this.listeners) {
      listener(event)
    }
  }

  /**
   * Kiểm tra sức khỏe thật của tất cả Adapter và đồng bộ trạng thái vào Registry.
   */
  async refreshRuntimeHealth(signal?: AbortSignal): Promise<RuntimeHealth[]> {
    const results: RuntimeHealth[] = []
    for (const adapter of this.adapters.values()) {
      const health = await adapter.checkHealth(signal)
      this.registry.syncRuntimeHealth(health)
      this.emit(
        'runtime.health_checked',
        health.healthy
          ? `Adapter ${adapter.id} sẵn sàng (${health.mode})`
          : `Adapter ${adapter.id} chưa sẵn sàng: ${health.error ?? 'disconnected'}`,
        { detail: health },
      )
      results.push(health)
    }
    this.schedule()
    return results
  }

  pauseAgent(agentId: string): AgentRecord | undefined {
    const updated = this.registry.pause(agentId)
    if (updated) {
      this.emit('agent.status_changed', `Agent ${agentId} → ${updated.status}`, { agentId })
    }
    return updated
  }

  resumeAgent(agentId: string): AgentRecord | undefined {
    const updated = this.registry.resume(agentId)
    if (updated) {
      this.emit('agent.status_changed', `Agent ${agentId} → ${updated.status}`, { agentId })
      this.schedule()
    }
    return updated
  }

  getTask(taskId: string): OrchestratorTask | undefined {
    const found = this.tasks.get(taskId)
    return found ? cloneTask(found) : undefined
  }

  listTasks(): OrchestratorTask[] {
    return Array.from(this.tasks.values()).map(cloneTask)
  }

  /**
   * Nộp tác vụ mới vào hàng đợi.
   * - Kiểm tra phụ thuộc tồn tại.
   * - Với tác vụ External CLI: bắt buộc `userInitiated === true`.
   * - Với tác vụ cần ghi: chuyển sang `awaiting_approval` và tạo ApprovalRequest.
   */
  submitTask(submission: TaskSubmission): OrchestratorTask {
    const id = submission.id?.trim() || `task_${++this.taskSeq}`
    if (this.tasks.has(id)) {
      throw new Error(`Task ID "${id}" đã tồn tại.`)
    }

    const dependsOn = Array.from(new Set(submission.dependsOn ?? []))
    for (const depId of dependsOn) {
      if (!this.tasks.has(depId)) {
        throw new Error(`Phụ thuộc "${depId}" không tồn tại trong Orchestrator.`)
      }
    }

    const targetsExternalCli =
      submission.capability.endsWith('.read_only') ||
      submission.capability === 'coding.approved_edit' ||
      (submission.preferredAgentId
        ? this.registry.get(submission.preferredAgentId)?.kind === 'external_cli'
        : false)

    if (targetsExternalCli && !submission.userInitiated) {
      throw new Error(
        'Nhiệm vụ giao cho External CLI (agy/gemini/claude/opencode/qwen/aider) bắt buộc phải do người dùng chủ động khởi tạo (userInitiated=true).',
      )
    }

    if (submission.capability === 'coding.approved_edit') {
      if (!submission.requiresWriteApproval || submission.approvalAction !== 'file_write') {
        throw new Error(
          'Nhiệm vụ coding.approved_edit bắt buộc phải đi qua ApprovalGate (requiresWriteApproval=true, approvalAction="file_write") và khai báo targetPaths.',
        )
      }
    }

    const requiresWriteApproval = Boolean(submission.requiresWriteApproval)
    const nowIso = new Date().toISOString()

    const task: OrchestratorTask = {
      id,
      title: submission.title.trim() || id,
      capability: submission.capability,
      preferredAgentId: submission.preferredAgentId,
      priority: submission.priority ?? 'normal',
      dependsOn,
      status: 'queued',
      userInitiated: Boolean(submission.userInitiated),
      requiresWriteApproval,
      approvalAction: requiresWriteApproval
        ? submission.approvalAction ?? 'file_write'
        : undefined,
      approvalStatus: requiresWriteApproval ? 'pending' : 'not_required',
      targetPaths: [...(submission.targetPaths ?? [])],
      payload: submission.payload,
      logs: [],
      createdAt: nowIso,
      attempts: 0,
    }

    if (requiresWriteApproval) {
      const approvalRes = this.approvalGate.requestApproval({
        taskId: id,
        agentId: submission.preferredAgentId,
        action: submission.approvalAction ?? 'file_write',
        summary: submission.approvalSummary ?? submission.title,
        targetPaths: submission.targetPaths,
      })
      if (!approvalRes.ok) {
        throw new Error(approvalRes.error)
      }
      task.status = 'awaiting_approval'
      task.approvalRequestId = approvalRes.request.id
      this.tasks.set(id, task)
      this.emit('approval.requested', `Chờ xác nhận cho tác vụ ${id}: ${approvalRes.request.summary}`, {
        taskId: id,
        approvalId: approvalRes.request.id,
      })
      this.emit('task.awaiting_approval', `Tác vụ ${id} đang chờ người dùng phê duyệt thao tác ghi.`, {
        taskId: id,
        approvalId: approvalRes.request.id,
      })
      return cloneTask(task)
    }

    this.tasks.set(id, task)
    this.emit('task.queued', `Đã đưa tác vụ "${task.title}" vào hàng đợi.`, { taskId: id })
    this.schedule()
    return cloneTask(task)
  }

  approveTask(taskId: string, decidedBy: string, reason?: string): ApprovalRequest | undefined {
    const task = this.tasks.get(taskId)
    if (!task || !task.approvalRequestId || task.status !== 'awaiting_approval') return undefined
    const decided = this.approvalGate.approve(task.approvalRequestId, decidedBy, reason)
    if (!decided) return undefined
    task.approvalStatus = 'approved'
    task.status = 'queued'
    this.emit('approval.decided', `Đã phê duyệt thao tác cho tác vụ ${taskId} bởi ${decidedBy}.`, {
      taskId,
      approvalId: decided.id,
    })
    this.schedule()
    return decided
  }

  rejectTask(taskId: string, decidedBy: string, reason?: string): ApprovalRequest | undefined {
    const task = this.tasks.get(taskId)
    if (!task || !task.approvalRequestId || task.status !== 'awaiting_approval') return undefined
    const decided = this.approvalGate.reject(task.approvalRequestId, decidedBy, reason)
    if (!decided) return undefined
    task.approvalStatus = 'rejected'
    task.status = 'cancelled'
    task.error = decided.reason ?? 'Người dùng từ chối thao tác ghi.'
    task.finishedAt = new Date().toISOString()
    this.emit('approval.decided', `Đã từ chối thao tác cho tác vụ ${taskId} bởi ${decidedBy}.`, {
      taskId,
      approvalId: decided.id,
    })
    this.emit('task.cancelled', task.error, { taskId })
    this.schedule()
    return decided
  }

  async cancelTask(taskId: string): Promise<boolean> {
    const task = this.tasks.get(taskId)
    if (!task) return false
    if (task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled') {
      return false
    }

    const controller = this.controllers.get(taskId)
    if (controller) {
      controller.abort()
      const agent = task.assignedAgentId ? this.registry.get(task.assignedAgentId) : undefined
      const adapter = agent ? this.adapters.get(agent.adapterId) : undefined
      if (adapter) {
        await adapter.cancel(taskId)
      }
      return true
    }

    task.status = 'cancelled'
    task.error = 'Tác vụ đã bị người dùng hủy trước khi thực thi.'
    task.finishedAt = new Date().toISOString()
    this.emit('task.cancelled', task.error, { taskId })
    this.schedule()
    return true
  }

  retryTask(taskId: string): OrchestratorTask | undefined {
    const task = this.tasks.get(taskId)
    if (!task) return undefined
    if (task.status !== 'failed' && task.status !== 'cancelled') return cloneTask(task)
    if (task.requiresWriteApproval && task.approvalStatus !== 'approved') {
      throw new Error('Không thể chạy lại tác vụ ghi khi chưa được người dùng phê duyệt.')
    }
    task.status = 'queued'
    task.error = undefined
    task.output = undefined
    task.assignedAgentId = undefined
    task.startedAt = undefined
    task.finishedAt = undefined
    this.emit('task.queued', `Đưa tác vụ "${task.title}" vào hàng đợi để chạy lại.`, { taskId })
    this.schedule()
    return cloneTask(task)
  }

  /** Chờ một tác vụ đạt trạng thái kết thúc hoặc dừng ở blocked/awaiting_approval. */
  async waitForTask(taskId: string, timeoutMs = 15_000): Promise<OrchestratorTask> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const running = this.runningPromises.get(taskId)
      if (running) {
        await running
      }
      const current = this.tasks.get(taskId)
      if (!current) throw new Error(`Không tìm thấy task ${taskId}`)
      if (
        current.status === 'completed' ||
        current.status === 'failed' ||
        current.status === 'cancelled' ||
        current.status === 'awaiting_approval' ||
        current.status === 'blocked'
      ) {
        return cloneTask(current)
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error(`Hết thời gian chờ task ${taskId}`)
  }

  /** Chờ toàn bộ tác vụ đang chạy hiện tại kết thúc. */
  async drain(): Promise<void> {
    while (this.runningPromises.size > 0) {
      await Promise.allSettled(Array.from(this.runningPromises.values()))
    }
  }

  private selectAgentForTask(task: OrchestratorTask): {
    agent?: AgentRecord
    blockReason?: string
  } {
    if (task.preferredAgentId) {
      const target = this.registry.get(task.preferredAgentId)
      if (!target) {
        return { blockReason: `Không tìm thấy Agent "${task.preferredAgentId}" trong Registry.` }
      }
      if (!target.capabilities.includes(task.capability)) {
        return {
          blockReason: `Agent "${target.id}" không hỗ trợ capability "${task.capability}".`,
        }
      }
      if (target.status === 'disconnected' || target.status === 'unavailable') {
        return {
          blockReason: `Agent "${target.id}" đang ở trạng thái ${target.status} (chưa xác minh kết nối thật).`,
        }
      }
      if (target.status === 'paused' || target.status === 'error') {
        return { blockReason: `Agent "${target.id}" đang ở trạng thái ${target.status}.` }
      }
      if (target.activeTaskIds.length >= target.maxConcurrentTasks) {
        return { blockReason: `Agent "${target.id}" đang bận (${target.activeTaskIds.length}/${target.maxConcurrentTasks}).` }
      }
      return { agent: target }
    }

    const ready = this.registry.listReadyFor(task.capability)
    if (ready.length > 0) {
      ready.sort((a, b) => a.activeTaskIds.length - b.activeTaskIds.length)
      return { agent: ready[0] }
    }

    const matching = this.registry.listByCapability(task.capability)
    if (matching.length === 0) {
      return { blockReason: `Không có Agent nào đăng ký capability "${task.capability}".` }
    }
    const statuses = matching.map((a) => `${a.id}:${a.status}`).join(', ')
    return { blockReason: `Chưa có Agent sẵn sàng cho "${task.capability}" (${statuses}).` }
  }

  /**
   * Vòng lập lịch:
   * 1) Kiểm tra phụ thuộc DAG (fail dây chuyền nếu cha lỗi/hủy; giữ blocked nếu cha chưa xong).
   * 2) Sắp xếp tác vụ đủ điều kiện theo priority → FIFO.
   * 3) Gán cho Agent sẵn sàng và kích hoạt Adapter tương ứng.
   */
  schedule(): void {
    const candidates: OrchestratorTask[] = []

    for (const task of this.tasks.values()) {
      if (task.status !== 'queued' && task.status !== 'blocked') continue

      if (task.requiresWriteApproval && !this.approvalGate.isApproved(task.approvalRequestId)) {
        task.status = 'awaiting_approval'
        continue
      }

      // Kiểm tra phụ thuộc DAG
      let failedDep: OrchestratorTask | undefined
      let pendingDep: OrchestratorTask | undefined
      for (const depId of task.dependsOn) {
        const dep = this.tasks.get(depId)
        if (!dep) continue
        if (dep.status === 'failed' || dep.status === 'cancelled') {
          failedDep = dep
          break
        }
        if (dep.status !== 'completed') {
          pendingDep = dep
        }
      }

      if (failedDep) {
        task.status = 'failed'
        task.error = `Hủy thực thi vì tác vụ phụ thuộc "${failedDep.id}" đã ${failedDep.status}.`
        task.finishedAt = new Date().toISOString()
        this.emit('task.failed', task.error, { taskId: task.id })
        continue
      }

      if (pendingDep) {
        if (task.status !== 'blocked') {
          task.status = 'blocked'
          this.emit('task.blocked', `Chờ tác vụ phụ thuộc "${pendingDep.id}" hoàn tất.`, {
            taskId: task.id,
          })
        }
        continue
      }

      candidates.push(task)
    }

    candidates.sort((a, b) => {
      const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
      if (pDiff !== 0) return pDiff
      return a.createdAt.localeCompare(b.createdAt)
    })

    for (const task of candidates) {
      const { agent, blockReason } = this.selectAgentForTask(task)
      if (!agent) {
        if (task.status !== 'blocked') {
          task.status = 'blocked'
          task.error = blockReason
          this.emit('task.blocked', blockReason ?? 'Chưa có Agent sẵn sàng.', { taskId: task.id })
        }
        continue
      }

      const adapter = this.adapters.get(agent.adapterId)
      if (!adapter) {
        task.status = 'failed'
        task.error = `Không tìm thấy RuntimeAdapter "${agent.adapterId}" cho Agent "${agent.id}".`
        task.finishedAt = new Date().toISOString()
        this.emit('task.failed', task.error, { taskId: task.id, agentId: agent.id })
        continue
      }

      this.dispatchTask(task, agent, adapter)
    }
  }

  private dispatchTask(
    task: OrchestratorTask,
    agent: AgentRecord,
    adapter: AgentRuntimeAdapter,
  ): void {
    const startMs = Date.now()
    const controller = new AbortController()
    this.controllers.set(task.id, controller)

    task.assignedAgentId = agent.id
    task.status = 'assigned'
    task.error = undefined
    task.attempts += 1
    this.registry.markTaskStarted(agent.id, task.id)
    this.emit('task.assigned', `Giao "${task.title}" cho ${agent.name} (${agent.kind}).`, {
      taskId: task.id,
      agentId: agent.id,
    })

    task.status = 'running'
    task.startedAt = new Date().toISOString()
    this.emit('task.started', `Bắt đầu chạy tác vụ "${task.title}" trên ${agent.id}.`, {
      taskId: task.id,
      agentId: agent.id,
    })

    const runPromise = (async () => {
      try {
        const output = await adapter.execute({
          task: cloneTask(task),
          agent: this.registry.get(agent.id) ?? agent,
          signal: controller.signal,
          onLog: (entry) => {
            task.logs.push(entry)
            this.emit('task.log', entry.message, {
              taskId: task.id,
              agentId: agent.id,
              detail: entry,
            })
          },
        })

        const durationMs = output.durationMs ?? Date.now() - startMs
        if (controller.signal.aborted) {
          task.status = 'cancelled'
          task.error = 'Tác vụ đã bị hủy.'
          task.finishedAt = new Date().toISOString()
          this.registry.markTaskFinished(agent.id, task.id, 'cancelled', durationMs)
          this.emit('task.cancelled', task.error, { taskId: task.id, agentId: agent.id })
        } else {
          task.status = 'completed'
          task.output = output
          task.finishedAt = new Date().toISOString()
          this.registry.markTaskFinished(agent.id, task.id, 'completed', durationMs)
          this.emit('task.completed', output.summary, {
            taskId: task.id,
            agentId: agent.id,
            detail: output,
          })
        }
      } catch (err) {
        const durationMs = Date.now() - startMs
        const message = err instanceof Error ? err.message : String(err)
        const wasCancelled = controller.signal.aborted || message === 'TASK_CANCELLED'
        if (wasCancelled) {
          task.status = 'cancelled'
          task.error = 'Tác vụ đã bị hủy an toàn.'
          task.finishedAt = new Date().toISOString()
          this.registry.markTaskFinished(agent.id, task.id, 'cancelled', durationMs)
          this.emit('task.cancelled', task.error, { taskId: task.id, agentId: agent.id })
        } else {
          task.status = 'failed'
          task.error = message
          task.finishedAt = new Date().toISOString()
          this.registry.markTaskFinished(agent.id, task.id, 'failed', durationMs, message)
          this.emit('task.failed', message, { taskId: task.id, agentId: agent.id })
        }
      } finally {
        this.controllers.delete(task.id)
        this.runningPromises.delete(task.id)
        this.schedule()
      }
    })()

    this.runningPromises.set(task.id, runPromise)
  }
}
