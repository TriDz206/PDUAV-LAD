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
   Dedicated Qwen Code CLI Runtime Adapter (v0.29.3 · READ-ONLY + Billing Guard)
   --------------------------------------------------------------------------
   Provider/adapter riêng cho Qwen Code CLI (`qwen v0.29.3`) chạy qua Local
   Runtime Bridge trên 127.0.0.1:
   - Phát hiện binary & version thực tế (`0.29.3`) và trạng thái auth/model
     qua `/health` (0 lệnh gọi LLM, 0 phát sinh API billing).
   - Luôn chạy chế độ READ-ONLY (`--approval-mode plan --output-format text
     --chat-recording=false`), chặn mọi yêu cầu `file_write`.
   - Hỗ trợ ApprovalGate cho `approvalAction: 'cli_execute'` (phải được phê
     duyệt trước khi thực thi) và từ chối mọi thao tác ghi đĩa.
   - Chặn cấu hình API trả phí (openai/anthropic/gemini/vertex-ai/subscription)
     khi `allowPaidModel !== true`.
   - Stream stdout/stderr thật qua SSE vào Runtime Logs của TaskOrchestrator
     và hỗ trợ hủy tiến trình con an toàn qua AbortSignal + `/tasks/:id/cancel`.
   ========================================================================== */

export const QWEN_ADAPTER_ID = 'adapter-qwen'
export const QWEN_AGENT_ID = 'cli-qwen'

export const QWEN_SUPPORTED_CAPABILITIES: readonly AgentCapability[] = [
  'coding.read_only',
  'frontend.read_only',
  'refactor.read_only',
  'review.read_only',
  'analysis.read_only',
] as const

const QWEN_FREE_AUTH_TYPES = new Set(['qwen-oauth'])
const QWEN_OAUTH_FREE_MODELS = new Set([
  'coder-model',
  'vision-model',
  'qwen3-coder-plus',
  'qwen3-coder-flash',
])

export interface QwenCodeAdapterOptions {
  baseUrl?: string
  token?: string
  fetchImpl?: typeof fetch
  healthTimeoutMs?: number
}

export function isFreeQwenRequest(params: {
  authType?: string
  model?: string
  allowPaidModel?: boolean
  authenticatedProviders?: string[]
}): boolean {
  if (params.allowPaidModel === true) return true

  const authType = typeof params.authType === 'string' ? params.authType.trim() : ''
  if (authType && !QWEN_FREE_AUTH_TYPES.has(authType)) {
    return false
  }

  const providers = params.authenticatedProviders ?? []
  const hasPaidProvider = providers.some((p) => !QWEN_FREE_AUTH_TYPES.has(p))
  if (hasPaidProvider && authType !== 'qwen-oauth') {
    return false
  }

  const model = typeof params.model === 'string' ? params.model.trim() : ''
  if (
    model &&
    authType !== 'qwen-oauth' &&
    !QWEN_OAUTH_FREE_MODELS.has(model) &&
    !/-free$/i.test(model)
  ) {
    return false
  }

  return true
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

export class QwenCodeAdapter implements AgentRuntimeAdapter {
  readonly id = QWEN_ADAPTER_ID
  readonly kind = 'external_cli' as const
  readonly mode = 'read_only' as const

  private readonly baseUrl: string
  private token: string
  private readonly fetchImpl: typeof fetch
  private readonly healthTimeoutMs: number

  constructor(options: QwenCodeAdapterOptions = {}) {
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
   * Kiểm tra sức khỏe thật của Qwen Code CLI v0.29.3 qua Local Runtime Bridge
   * (`--version`, cấu hình `~/.qwen` cục bộ). 0 lệnh gọi LLM, 0 chi phí billing.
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
        error: 'Chưa cấu hình X-PDUAV-Bridge-Token cho QwenCodeAdapter.',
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
          error: `Bridge từ chối kiểm tra Qwen Code CLI (HTTP ${response.status})${text ? `: ${text}` : ''}`,
        }
      }

      const data = (await response.json()) as BridgeHealthResponse
      const qwenProbe = (data.agents ?? []).find(
        (agent) => agent.provider === 'qwen' || agent.id === QWEN_AGENT_ID,
      )

      return {
        adapterId: this.id,
        kind: this.kind,
        healthy: Boolean(data.ok),
        reachable: true,
        mode: data.mode === 'read_only' ? 'read_only' : this.mode,
        checkedAt,
        agents: qwenProbe ? [qwenProbe] : [],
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
        error: `Không kết nối được Bridge cho Qwen Code CLI tại ${this.baseUrl} (${detail}).`,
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
        'Từ chối chạy Qwen Code CLI: nhiệm vụ phải do người dùng chủ động giao (userInitiated=true).',
      )
    }
    if (!this.token) {
      throw new Error('Chưa cấu hình token xác thực cho Qwen Code Bridge.')
    }
    if (task.requiresWriteApproval) {
      if (task.approvalAction === 'file_write' || !task.approvalAction) {
        throw new Error(
          'QwenCodeAdapter đang khóa chế độ READ-ONLY (--approval-mode plan). Không cho phép tự ý ghi file.',
        )
      }
      if (task.approvalStatus !== 'approved') {
        throw new Error(
          'Nhiệm vụ Qwen Code CLI yêu cầu xác nhận ApprovalGate trước khi thực thi.',
        )
      }
    }
    if (agent.authStatus === 'auth_required') {
      throw new Error(
        'Qwen Code CLI đã phát hiện nhưng chưa xác thực (~/.qwen/oauth_creds.json hoặc settings.json). Không chạy để tránh lỗi/billing.',
      )
    }
    if (!QWEN_SUPPORTED_CAPABILITIES.includes(task.capability)) {
      throw new Error(`QwenCodeAdapter không hỗ trợ capability "${task.capability}".`)
    }

    const payload = task.payload as ExternalCliAnalysisPayload
    if (!payload || typeof payload.prompt !== 'string' || payload.prompt.trim().length === 0) {
      throw new Error('Thiếu prompt hợp lệ cho Qwen Code CLI.')
    }

    const chosenModel =
      typeof payload.model === 'string' && payload.model.trim().length > 0
        ? payload.model.trim()
        : agent.defaultModel
    const chosenAuthType =
      typeof payload.authType === 'string' && payload.authType.trim().length > 0
        ? payload.authType.trim()
        : agent.authStatus === 'free_tier_only'
          ? 'qwen-oauth'
          : undefined

    if (
      !isFreeQwenRequest({
        authType: chosenAuthType,
        model: chosenModel,
        allowPaidModel: payload.allowPaidModel === true,
        authenticatedProviders: agent.authenticatedProviders,
      })
    ) {
      throw new Error(
        `Chặn chạy Qwen Code CLI (authType="${chosenAuthType ?? 'auto'}", model="${chosenModel ?? 'default'}") để tránh phát sinh API billing ngoài ý muốn. Chỉ cho phép qwen-oauth free-tier trừ khi bật allowPaidModel.`,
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
          provider: 'qwen',
          capability: task.capability,
          model: chosenModel,
          authType: chosenAuthType,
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
        throw new Error(`Bridge từ chối Qwen Code task (HTTP ${submitRes.status}): ${errBody}`)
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
        throw new Error(
          `Không mở được SSE stream cho Qwen Code task ${task.id} (HTTP ${sseRes.status})`,
        )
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
        throw new Error('SSE stream của Qwen Code kết thúc trước khi có trạng thái hoàn tất.')
      }
      if (finalEvent.type === 'cancelled') {
        throw new Error('TASK_CANCELLED')
      }
      if (finalEvent.type === 'failed') {
        throw new Error(
          finalEvent.error ||
            `Qwen Code CLI kết thúc với lỗi (exit=${finalEvent.exitCode ?? 'unknown'}).`,
        )
      }

      const stdout = finalEvent.stdout ?? ''
      const stderr = finalEvent.stderr ?? ''
      return {
        source: 'EXTERNAL_CLI',
        provider: 'qwen',
        summary:
          stdout.trim().split('\n')[0]?.slice(0, 160) ||
          `Qwen Code CLI (${agent.version || 'v0.29.3'}) hoàn tất READ-ONLY (exit 0).`,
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
