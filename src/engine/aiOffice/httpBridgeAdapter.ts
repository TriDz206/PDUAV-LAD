import { LOCAL_BRIDGE_ADAPTER_ID } from './agentRegistry'
import { validateWorkspaceRelativePath } from './approvalGate'
import type {
  AgentRuntimeAdapter,
  ExternalCliAnalysisPayload,
  ExternalCliProvider,
  ProbedAgentStatus,
  RuntimeExecutionContext,
  RuntimeHealth,
  TaskOutput,
} from './types'

/* ==========================================================================
   Phase 1A · Local Runtime Bridge HTTP/SSE Adapter
   --------------------------------------------------------------------------
   Kết nối từ trình duyệt / Node test tới `scripts/agent-bridge.mjs` chạy trên
   127.0.0.1 để giao nhiệm vụ READ-ONLY cho các CLI thật (`agy`, `gemini`, `claude`).

   Nguyên tắc bảo mật & trung thực:
   - Chỉ cho phép kết nối loopback (`127.0.0.1` hoặc `localhost`).
   - Bắt buộc gửi header xác thực `X-PDUAV-Bridge-Token`.
   - Khi Bridge chưa chạy hoặc từ chối xác thực → báo trung thực `reachable: false`
     và `disconnected`, KHÔNG BAO GIỜ giả lập kết quả thành công.
   - Bắt buộc `task.userInitiated === true` mới được gọi External CLI.
   ========================================================================== */

export interface LocalBridgeAdapterOptions {
  baseUrl?: string
  token?: string
  fetchImpl?: typeof fetch
  healthTimeoutMs?: number
}

const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

export function assertLoopbackBridgeUrl(rawUrl: string): string {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`Bridge URL không hợp lệ: "${rawUrl}"`)
  }
  if (parsed.protocol !== 'http:') {
    throw new Error(`Local Runtime Bridge chỉ hỗ trợ giao thức http:// nội bộ, nhận được "${parsed.protocol}"`)
  }
  if (!ALLOWED_LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `Từ chối kết nối Bridge ngoài loopback (${parsed.hostname}). Chỉ cho phép 127.0.0.1 hoặc localhost.`,
    )
  }
  return parsed.origin
}

interface BridgeHealthJson {
  ok: boolean
  mode: 'read_only'
  workspaceRoot: string
  activeProcesses: number
  maxConcurrent: number
  agents: ProbedAgentStatus[]
}

interface BridgeEventPayload {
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

export class LocalBridgeHttpAdapter implements AgentRuntimeAdapter {
  readonly id = LOCAL_BRIDGE_ADAPTER_ID
  readonly kind = 'external_cli' as const
  readonly mode = 'read_only' as const

  private readonly baseUrl: string
  private token: string
  private readonly fetchImpl: typeof fetch
  private readonly healthTimeoutMs: number

  constructor(options: LocalBridgeAdapterOptions = {}) {
    this.baseUrl = assertLoopbackBridgeUrl(options.baseUrl ?? 'http://127.0.0.1:8787')
    this.token = options.token ?? ''
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.healthTimeoutMs = options.healthTimeoutMs ?? 3000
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
        error: 'Chưa cấu hình X-PDUAV-Bridge-Token cho Local Runtime Bridge.',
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
          error: `Bridge từ chối yêu cầu (HTTP ${response.status})${text ? `: ${text}` : ''}`,
        }
      }

      const data = (await response.json()) as BridgeHealthJson
      return {
        adapterId: this.id,
        kind: this.kind,
        healthy: Boolean(data.ok),
        reachable: true,
        mode: data.mode === 'read_only' ? 'read_only' : this.mode,
        checkedAt,
        agents: Array.isArray(data.agents) ? data.agents : [],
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
        error: `Không kết nối được Local Runtime Bridge tại ${this.baseUrl} (${detail}).`,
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
        'Từ chối chạy External CLI: nhiệm vụ phải do người dùng chủ động giao (userInitiated=true).',
      )
    }
    if (!this.token) {
      throw new Error('Chưa cấu hình token xác thực cho Local Runtime Bridge.')
    }
    if (!agent.provider) {
      throw new Error(`Agent ${agent.id} không có provider CLI hợp lệ.`)
    }
    if (task.requiresWriteApproval) {
      throw new Error(
        'Local Runtime Bridge đang khóa ở chế độ READ-ONLY / ANALYSIS; không cho phép CLI tự ghi file.',
      )
    }

    const payload = task.payload as ExternalCliAnalysisPayload
    if (!payload || typeof payload.prompt !== 'string' || payload.prompt.trim().length === 0) {
      throw new Error('Thiếu prompt phân tích hợp lệ cho External CLI.')
    }

    let workingSubdir: string | undefined
    if (payload.workingSubdir) {
      const check = validateWorkspaceRelativePath(payload.workingSubdir)
      if (!check.valid || !check.normalized) {
        throw new Error(check.reason ?? 'workingSubdir nằm ngoài workspace.')
      }
      workingSubdir = check.normalized
    }

    const provider: ExternalCliProvider = agent.provider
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
          provider,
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
        throw new Error(`Bridge từ chối nhiệm vụ (HTTP ${submitRes.status}): ${errBody}`)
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
        throw new Error(`Không mở được luồng SSE cho task ${task.id} (HTTP ${sseRes.status})`)
      }

      const reader = sseRes.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let finalEvent: BridgeEventPayload | null = null

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })

        let boundary = buffer.indexOf('\n\n')
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          boundary = buffer.indexOf('\n\n')

          const dataLine = frame
            .split('\n')
            .find((line) => line.startsWith('data:'))
          if (!dataLine) continue

          const jsonText = dataLine.slice(5).trim()
          if (!jsonText) continue

          let event: BridgeEventPayload
          try {
            event = JSON.parse(jsonText) as BridgeEventPayload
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
        throw new Error('Kết nối SSE kết thúc trước khi nhận trạng thái hoàn tất từ Bridge.')
      }
      if (finalEvent.type === 'cancelled') {
        throw new Error('TASK_CANCELLED')
      }
      if (finalEvent.type === 'failed') {
        throw new Error(finalEvent.error || `CLI ${provider} kết thúc với lỗi (exit=${finalEvent.exitCode ?? 'unknown'}).`)
      }

      const stdout = finalEvent.stdout ?? ''
      const stderr = finalEvent.stderr ?? ''
      return {
        source: 'EXTERNAL_CLI',
        provider,
        summary: stdout.trim().split('\n')[0]?.slice(0, 160) || `CLI ${provider} hoàn tất (exit 0).`,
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
