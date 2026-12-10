import { validateWorkspaceRelativePath } from './approvalGate'
import { assertLoopbackBridgeUrl } from './httpBridgeAdapter'
import type {
  AgentCapability,
  AgentRuntimeAdapter,
  ExternalCliAnalysisPayload,
  ProbedAgentStatus,
  RuntimeExecutionContext,
  RuntimeHealth,
  TaskOutput,
} from './types'

/* ==========================================================================
   Dedicated OpenCode Runtime Adapter (READ-ONLY + Zero Unexpected Billing)
   --------------------------------------------------------------------------
   Adapter riêng cho OpenCode CLI (`opencode v2.4.3`) chạy qua Local Runtime
   Bridge trên 127.0.0.1:
   - Hỗ trợ coding, frontend, refactor, review và analysis ở chế độ READ-ONLY
     (`opencode run --agent plan --archived --model <free-model>`).
   - Chặn tự ý ghi file khi Bridge đang READ-ONLY.
   - Chặn model không thuộc nhóm `*-free` trừ khi người dùng chủ động bật
     `allowPaidModel: true`, bảo vệ không phát sinh API billing ngoài ý muốn.
   - Stream stdout/stderr thật qua SSE vào Runtime Logs của Task Orchestrator.
   - Báo trung thực `disconnected` / `unavailable` khi Bridge tắt hoặc thiếu binary.
   ========================================================================== */

export const OPENCODE_ADAPTER_ID = 'adapter-opencode'
export const OPENCODE_AGENT_ID = 'cli-opencode'
export const DEFAULT_OPENCODE_MODEL = 'opencode/deepseek-v4.1-flash-free'

export const OPENCODE_SUPPORTED_CAPABILITIES: readonly AgentCapability[] = [
  'coding.read_only',
  'frontend.read_only',
  'refactor.read_only',
  'review.read_only',
  'analysis.read_only',
] as const

export interface OpenCodeAdapterOptions {
  baseUrl?: string
  token?: string
  fetchImpl?: typeof fetch
  healthTimeoutMs?: number
}

export function isFreeOpenCodeModel(modelId: string): boolean {
  return /^opencode\/[a-z0-9._-]+-free$/i.test(modelId.trim())
}

interface BridgeHealthResponse {
  ok: boolean
  mode: 'read_only'
  agents: ProbedAgentStatus[]
}

interface BridgeSseEvent {
  type: 'log' | 'completed' | 'failed' | 'cancelled'
  timestamp: string
  stream?: 'stdout' | 'stderr' | 'system'
  message?: string
  stdout?: string
  stderr?: string
  exitCode?: number | null
  durationMs?: number
  error?: string
}

export class OpenCodeAdapter implements AgentRuntimeAdapter {
  readonly id = OPENCODE_ADAPTER_ID
  readonly kind = 'external_cli' as const
  readonly mode = 'read_only' as const

  private readonly baseUrl: string
  private token: string
  private readonly fetchImpl: typeof fetch
  private readonly healthTimeoutMs: number

  constructor(options: OpenCodeAdapterOptions = {}) {
    this.baseUrl = assertLoopbackBridgeUrl(options.baseUrl ?? 'http://127.0.0.1:8787')
    this.token = options.token ?? ''
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.healthTimeoutMs = options.healthTimeoutMs ?? 4000
  }

  setToken(token: string): void {
    this.token = token
  }

  getBaseUrl(): string {
    return this.baseUrl
  }

  private buildHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = { ...extra }
    if (this.token) {
      headers['X-PDUAV-Bridge-Token'] = this.token
    }
    return headers
  }

  /**
   * Kiểm tra sức khỏe thực tế của OpenCode CLI qua Bridge (`--version`, `auth list`, `models`).
   * Tuyệt đối KHÔNG gọi inference LLM trong health check (0 chi phí billing).
   */
  async checkHealth(signal?: AbortSignal): Promise<RuntimeHealth> {
    const checkedAt = new Date().toISOString()
    if (!this.token) {
      return {
        adapterId: this.id,
        kind: this.kind,
        healthy: false,
        reachable: false,
        mode: this.mode,
        checkedAt,
        agents: [],
        error: 'Chưa cấu hình X-PDUAV-Bridge-Token cho OpenCodeAdapter.',
      }
    }

    const timeoutController = new AbortController()
    const timer = setTimeout(() => timeoutController.abort(), this.healthTimeoutMs)
    const onParentAbort = () => timeoutController.abort()
    signal?.addEventListener('abort', onParentAbort, { once: true })

    try {
      const response = await this.fetchImpl(`${this.baseUrl}/health`, {
        method: 'GET',
        headers: this.buildHeaders({ Accept: 'application/json' }),
        signal: timeoutController.signal,
      })

      if (!response.ok) {
        const text = await response.text().catch(() => '')
        return {
          adapterId: this.id,
          kind: this.kind,
          healthy: false,
          reachable: true,
          mode: this.mode,
          checkedAt,
          agents: [],
          error: `Bridge từ chối kiểm tra OpenCode (HTTP ${response.status})${text ? `: ${text}` : ''}`,
        }
      }

      const data = (await response.json()) as BridgeHealthResponse
      const openCodeProbe = (data.agents ?? []).find(
        (agent) => agent.provider === 'opencode' || agent.id === OPENCODE_AGENT_ID,
      )

      return {
        adapterId: this.id,
        kind: this.kind,
        healthy: Boolean(data.ok),
        reachable: true,
        mode: data.mode === 'read_only' ? 'read_only' : this.mode,
        checkedAt,
        agents: openCodeProbe ? [openCodeProbe] : [],
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return {
        adapterId: this.id,
        kind: this.kind,
        healthy: false,
        reachable: false,
        mode: this.mode,
        checkedAt,
        agents: [],
        error: `Không kết nối được Bridge cho OpenCode tại ${this.baseUrl} (${detail}).`,
      }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onParentAbort)
    }
  }

  async cancel(taskId: string): Promise<boolean> {
    if (!this.token) return false
    try {
      const response = await this.fetchImpl(
        `${this.baseUrl}/tasks/${encodeURIComponent(taskId)}/cancel`,
        {
          method: 'POST',
          headers: this.buildHeaders({ 'Content-Type': 'application/json' }),
        },
      )
      return response.ok
    } catch {
      return false
    }
  }

  async execute(ctx: RuntimeExecutionContext): Promise<TaskOutput> {
    const { task, agent, signal, onLog } = ctx

    if (!task.userInitiated) {
      throw new Error(
        'Từ chối chạy OpenCode CLI: nhiệm vụ phải do người dùng chủ động giao (userInitiated=true).',
      )
    }
    if (!this.token) {
      throw new Error('Chưa cấu hình token xác thực cho OpenCode Bridge.')
    }
    if (task.requiresWriteApproval) {
      throw new Error(
        'OpenCodeAdapter đang khóa chế độ READ-ONLY (--agent plan). Không cho phép tự ý ghi file.',
      )
    }
    if (!OPENCODE_SUPPORTED_CAPABILITIES.includes(task.capability)) {
      throw new Error(`OpenCodeAdapter không hỗ trợ capability "${task.capability}".`)
    }

    const payload = task.payload as ExternalCliAnalysisPayload
    if (!payload || typeof payload.prompt !== 'string' || payload.prompt.trim().length === 0) {
      throw new Error('Thiếu prompt hợp lệ cho OpenCode CLI.')
    }

    const chosenModel =
      typeof payload.model === 'string' && payload.model.trim().length > 0
        ? payload.model.trim()
        : agent.defaultModel || DEFAULT_OPENCODE_MODEL

    if (!isFreeOpenCodeModel(chosenModel) && payload.allowPaidModel !== true) {
      throw new Error(
        `Chặn model "${chosenModel}" để tránh phát sinh API billing ngoài ý muốn. Chỉ cho phép model *-free trừ khi bật allowPaidModel.`,
      )
    }

    let workingSubdir: string | undefined
    if (payload.workingSubdir) {
      const check = validateWorkspaceRelativePath(payload.workingSubdir)
      if (!check.valid || !check.normalized) {
        throw new Error(check.reason ?? 'workingSubdir nằm ngoài workspace.')
      }
      workingSubdir = check.normalized
    }

    const startMs = Date.now()
    const onAbort = () => {
      void this.cancel(task.id)
    }
    signal.addEventListener('abort', onAbort, { once: true })

    try {
      const submitRes = await this.fetchImpl(`${this.baseUrl}/tasks`, {
        method: 'POST',
        headers: this.buildHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          taskId: task.id,
          provider: 'opencode',
          capability: task.capability,
          model: chosenModel,
          allowPaidModel: payload.allowPaidModel === true,
          prompt: payload.prompt.trim(),
          workingSubdir,
          timeoutMs: payload.timeoutMs,
          userInitiated: true,
          mode: 'read_only',
        }),
        signal,
      })

      if (!submitRes.ok) {
        const errBody = await submitRes.text().catch(() => '')
        throw new Error(`Bridge từ chối OpenCode task (HTTP ${submitRes.status}): ${errBody}`)
      }

      const sseRes = await this.fetchImpl(
        `${this.baseUrl}/tasks/${encodeURIComponent(task.id)}/events`,
        {
          method: 'GET',
          headers: this.buildHeaders({ Accept: 'text/event-stream' }),
          signal,
        },
      )

      if (!sseRes.ok || !sseRes.body) {
        throw new Error(`Không mở được SSE stream cho OpenCode task ${task.id} (HTTP ${sseRes.status})`)
      }

      const reader = sseRes.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let finalEvent: BridgeSseEvent | null = null

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })

        let boundary = buffer.indexOf('\n\n')
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          boundary = buffer.indexOf('\n\n')

          const dataLine = frame.split('\n').find((line) => line.startsWith('data:'))
          if (!dataLine) continue
          const jsonText = dataLine.slice(5).trim()
          if (!jsonText) continue

          let event: BridgeSseEvent
          try {
            event = JSON.parse(jsonText) as BridgeSseEvent
          } catch {
            continue
          }

          if (event.type === 'log' && event.message !== undefined) {
            onLog({
              timestamp: event.timestamp || new Date().toISOString(),
              stream: event.stream ?? 'stdout',
              message: event.message,
            })
          } else if (
            event.type === 'completed' ||
            event.type === 'failed' ||
            event.type === 'cancelled'
          ) {
            finalEvent = event
          }
        }
      }

      if (!finalEvent) {
        throw new Error('SSE stream của OpenCode kết thúc trước khi có trạng thái hoàn tất.')
      }
      if (finalEvent.type === 'cancelled') {
        throw new Error('TASK_CANCELLED')
      }
      if (finalEvent.type === 'failed') {
        throw new Error(
          finalEvent.error ||
            `OpenCode CLI kết thúc với lỗi (exit=${finalEvent.exitCode ?? 'unknown'}).`,
        )
      }

      const stdout = finalEvent.stdout ?? ''
      const stderr = finalEvent.stderr ?? ''
      return {
        source: 'EXTERNAL_CLI',
        provider: 'opencode',
        summary:
          stdout.trim().split('\n')[0]?.slice(0, 160) ||
          `OpenCode (${chosenModel}) hoàn tất READ-ONLY (exit 0).`,
        stdout,
        stderr,
        exitCode: finalEvent.exitCode ?? 0,
        readOnlyEnforced: true,
        durationMs: finalEvent.durationMs ?? Date.now() - startMs,
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }
}
