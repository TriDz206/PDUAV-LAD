import { validateWorkspaceRelativePath } from './approvalGate'
import { redactSecrets } from './artifactStore'
import { assertLoopbackBridgeUrl } from './httpBridgeAdapter'
import type {
  AgentCapability,
  AgentRuntimeAdapter,
  AiderReadinessState,
  ExternalCliAnalysisPayload,
  ProbedAgentStatus,
  RuntimeExecutionContext,
  RuntimeHealth,
  TaskOutput,
} from './types'

/* ==========================================================================
   Dedicated Aider CLI Runtime Adapter (v0.86.2 · Real LLM + ApprovalGate)
   --------------------------------------------------------------------------
   Adapter riêng cho Aider CLI (`aider 0.86.2`) chạy qua Local Runtime Bridge
   trên 127.0.0.1:
   - Phân biệt trung thực: `not_installed`, `auth_required`, `model_unavailable`,
     `installed` (chưa xác minh LLM), `ready` (chỉ sau khi gọi LLM thật thành
     công), `running`, `failed`.
   - Hỗ trợ Ollama local (`ollama_chat/<model>` + `OLLAMA_API_BASE`) và API
     provider do người dùng tự cấu hình (không lưu API key ở frontend/log).
   - Mặc định chạy READ-ONLY (`--chat-mode ask`, gọi LLM thật không sửa file,
     KHÔNG dùng `--dry-run` làm bằng chứng LLM hoạt động).
   - Hỗ trợ `coding.approved_edit` CHỈ KHI có ApprovalGate đã phê duyệt rõ ràng
     (`approvalAction === 'file_write'`, `approvalStatus === 'approved'`,
     `targetPaths` hợp lệ nằm trong workspace).
   - Bảo vệ billing: mặc định chỉ cho phép model cục bộ (`ollama_chat/*`,
     `ollama/*`, `lm_studio/*`) hoặc `*-free` trừ khi người dùng chủ động bật
     `allowPaidModel: true`.
   - Stream stdout/stderr thật qua SSE, lọc secret, hỗ trợ timeout & cancel.
   ========================================================================== */

export const AIDER_ADAPTER_ID = 'adapter-aider'
export const AIDER_AGENT_ID = 'cli-aider'

export const AIDER_SUPPORTED_CAPABILITIES: readonly AgentCapability[] = [
  'coding.read_only',
  'coding.approved_edit',
  'frontend.read_only',
  'refactor.read_only',
  'review.read_only',
  'analysis.read_only',
] as const

export interface AiderAdapterOptions {
  baseUrl?: string
  token?: string
  fetchImpl?: typeof fetch
  healthTimeoutMs?: number
}

export interface AiderVerifyResult {
  ok: boolean
  readinessState: AiderReadinessState
  model?: string
  verifiedAt?: string
  exitCode?: number | null
  durationMs?: number
  stdout?: string
  stderr?: string
  error?: string
}

export function isFreeAiderRequest(params: {
  model?: string
  allowPaidModel?: boolean
  authenticatedProviders?: string[]
}): boolean {
  if (params.allowPaidModel === true) return true
  const model = typeof params.model === 'string' ? params.model.trim() : ''
  const isLocalOrFreeModel =
    model.length > 0 &&
    (/^(ollama|ollama_chat|lm_studio)\//i.test(model) || /[:-]free$/i.test(model))
  if (isLocalOrFreeModel) return true

  const providers = params.authenticatedProviders ?? []
  const hasLocalProvider = providers.some((p) =>
    /ollama:local|OLLAMA_API_BASE|LM_STUDIO_API_BASE/i.test(p),
  )
  const hasPaidProvider = providers.some(
    (p) => !/ollama:local|OLLAMA_API_BASE|LM_STUDIO_API_BASE/i.test(p),
  )
  if (hasPaidProvider) return false
  if (model.length > 0) return false
  return hasLocalProvider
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

export class AiderAdapter implements AgentRuntimeAdapter {
  readonly id = AIDER_ADAPTER_ID
  readonly kind = 'external_cli' as const
  readonly mode = 'read_only' as const

  private readonly baseUrl: string
  private token: string
  private readonly fetchImpl: typeof fetch
  private readonly healthTimeoutMs: number

  constructor(options: AiderAdapterOptions = {}) {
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
   * Kiểm tra trạng thái thực tế của Aider CLI qua Bridge (`--version`, Ollama local,
   * cấu hình model/auth cục bộ). Không gửi LLM request trong health check.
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
        error: 'Chưa cấu hình X-PDUAV-Bridge-Token cho AiderAdapter.',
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
        const text = redactSecrets(await response.text().catch(() => ''))
        return {
          adapterId: this.id,
          kind: this.kind,
          healthy: false,
          reachable: true,
          mode: this.mode,
          checkedAt,
          agents: [],
          error: `Bridge từ chối kiểm tra Aider CLI (HTTP ${response.status})${text ? `: ${text}` : ''}`,
        }
      }

      const data = (await response.json()) as BridgeHealthResponse
      const aiderProbe = (data.agents ?? []).find(
        (agent) => agent.provider === 'aider' || agent.id === AIDER_AGENT_ID,
      )

      return {
        adapterId: this.id,
        kind: this.kind,
        healthy: Boolean(data.ok),
        reachable: true,
        mode: data.mode === 'read_only' ? 'read_only' : this.mode,
        checkedAt,
        agents: aiderProbe ? [aiderProbe] : [],
      }
    } catch (err) {
      const detail = redactSecrets(err instanceof Error ? err.message : String(err))
      return {
        adapterId: this.id,
        kind: this.kind,
        healthy: false,
        reachable: false,
        mode: this.mode,
        checkedAt,
        agents: [],
        error: `Không kết nối được Bridge cho Aider CLI tại ${this.baseUrl} (${detail}).`,
      }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onParentAbort)
    }
  }

  /**
   * Gọi LLM thật tối giản (--chat-mode ask, KHÔNG --dry-run) qua Bridge để xác minh
   * Aider thực sự sẵn sàng (`ready`). Phải do người dùng chủ động kích hoạt.
   */
  async verifyLlm(options: {
    model?: string
    allowPaidModel?: boolean
    timeoutMs?: number
    signal?: AbortSignal
  } = {}): Promise<AiderVerifyResult> {
    if (!this.token) {
      return {
        ok: false,
        readinessState: 'auth_required',
        error: 'Chưa kết nối Local Runtime Bridge (thiếu X-PDUAV-Bridge-Token).',
      }
    }

    try {
      const response = await this.fetchImpl(`${this.baseUrl}/agents/aider/verify`, {
        method: 'POST',
        headers: this.buildHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          userInitiated: true,
          model: options.model?.trim() || undefined,
          allowPaidModel: options.allowPaidModel === true,
          timeoutMs: options.timeoutMs,
        }),
        signal: options.signal,
      })

      const body = (await response.json().catch(() => ({}))) as Partial<AiderVerifyResult>
      return {
        ok: Boolean(response.ok && body.ok),
        readinessState: body.readinessState ?? (response.ok ? 'ready' : 'failed'),
        model: body.model,
        verifiedAt: body.verifiedAt,
        exitCode: body.exitCode,
        durationMs: body.durationMs,
        stdout: body.stdout ? redactSecrets(body.stdout) : undefined,
        stderr: body.stderr ? redactSecrets(body.stderr) : undefined,
        error: body.error ? redactSecrets(body.error) : response.ok ? undefined : `HTTP ${response.status}`,
      }
    } catch (err) {
      return {
        ok: false,
        readinessState: 'failed',
        error: redactSecrets(err instanceof Error ? err.message : String(err)),
      }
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
        'Từ chối chạy Aider CLI: nhiệm vụ phải do người dùng chủ động giao (userInitiated=true).',
      )
    }
    if (!this.token) {
      throw new Error('Chưa cấu hình token xác thực cho Aider Bridge.')
    }
    if (agent.authStatus === 'auth_required') {
      throw new Error(
        agent.setupHint ||
          'Aider CLI đã phát hiện nhưng chưa cấu hình Ollama local hay API credentials. Không giả lập thực thi.',
      )
    }
    if (agent.authStatus === 'model_unavailable') {
      throw new Error(
        agent.setupHint ||
          'Aider CLI chưa có model khả dụng (Model Missing). Hãy tải model Ollama hoặc cấu hình AIDER_MODEL.',
      )
    }
    if (!AIDER_SUPPORTED_CAPABILITIES.includes(task.capability)) {
      throw new Error(`AiderAdapter không hỗ trợ capability "${task.capability}".`)
    }

    const isApprovedEdit = task.capability === 'coding.approved_edit'
    const validatedTargetPaths: string[] = []

    if (isApprovedEdit) {
      if (
        !task.requiresWriteApproval ||
        task.approvalAction !== 'file_write' ||
        task.approvalStatus !== 'approved' ||
        !task.approvalRequestId
      ) {
        throw new Error(
          'Từ chối chỉnh sửa file bằng Aider: nhiệm vụ coding.approved_edit bắt buộc phải được ApprovalGate phê duyệt tường minh.',
        )
      }
      if (!task.targetPaths || task.targetPaths.length === 0) {
        throw new Error(
          'Từ chối chỉnh sửa file bằng Aider: bắt buộc phải khai báo danh sách targetPaths nằm trong workspace.',
        )
      }
      for (const rawTarget of task.targetPaths) {
        const check = validateWorkspaceRelativePath(rawTarget)
        if (!check.valid || !check.normalized) {
          throw new Error(check.reason ?? `targetPath không hợp lệ: "${rawTarget}".`)
        }
        validatedTargetPaths.push(check.normalized)
      }
    } else if (task.requiresWriteApproval) {
      if (task.approvalAction === 'file_write' || !task.approvalAction) {
        throw new Error(
          'Nhiệm vụ READ-ONLY của Aider không cho phép file_write. Hãy dùng capability coding.approved_edit với ApprovalGate.',
        )
      }
      if (task.approvalStatus !== 'approved') {
        throw new Error('Nhiệm vụ Aider CLI yêu cầu xác nhận ApprovalGate trước khi thực thi.')
      }
    }

    const payload = task.payload as ExternalCliAnalysisPayload
    if (!payload || typeof payload.prompt !== 'string' || payload.prompt.trim().length === 0) {
      throw new Error('Thiếu prompt hợp lệ cho Aider CLI.')
    }

    const chosenModel =
      typeof payload.model === 'string' && payload.model.trim().length > 0
        ? payload.model.trim()
        : agent.defaultModel

    if (!chosenModel) {
      throw new Error(
        'Chưa có model khả dụng cho Aider CLI (Model Missing). Không tự đăng ký model chưa tồn tại.',
      )
    }

    if (
      !isFreeAiderRequest({
        model: chosenModel,
        allowPaidModel: payload.allowPaidModel === true,
        authenticatedProviders: agent.authenticatedProviders,
      })
    ) {
      throw new Error(
        `Chặn chạy Aider CLI (model="${chosenModel}") để tránh phát sinh API billing ngoài ý muốn. Mặc định chỉ cho phép model cục bộ (ollama_chat/*, ollama/*) hoặc *-free trừ khi người dùng bật allowPaidModel.`,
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

    const readOnlyFiles: string[] = []
    if (Array.isArray(payload.readOnlyFiles)) {
      for (const rf of payload.readOnlyFiles) {
        const check = validateWorkspaceRelativePath(rf)
        if (!check.valid || !check.normalized) {
          throw new Error(check.reason ?? `readOnlyFile không hợp lệ: "${rf}".`)
        }
        readOnlyFiles.push(check.normalized)
      }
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
          provider: 'aider',
          capability: task.capability,
          model: chosenModel,
          allowPaidModel: payload.allowPaidModel === true,
          prompt: payload.prompt.trim(),
          workingSubdir,
          readOnlyFiles: readOnlyFiles.length > 0 ? readOnlyFiles : undefined,
          timeoutMs: payload.timeoutMs,
          userInitiated: true,
          mode: isApprovedEdit ? 'write_approved' : 'read_only',
          ...(isApprovedEdit
            ? {
                approvalVerified: true,
                approvalId: task.approvalRequestId,
                targetPaths: validatedTargetPaths,
              }
            : {}),
        }),
        signal,
      })

      if (!submitRes.ok) {
        const errBody = redactSecrets(await submitRes.text().catch(() => ''))
        throw new Error(`Bridge từ chối Aider task (HTTP ${submitRes.status}): ${errBody}`)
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
          `Không mở được SSE stream cho Aider task ${task.id} (HTTP ${sseRes.status})`,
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
              message: redactSecrets(event.message),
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
        throw new Error('SSE stream của Aider kết thúc trước khi có trạng thái hoàn tất.')
      }
      if (finalEvent.type === 'cancelled') {
        throw new Error('TASK_CANCELLED')
      }
      if (finalEvent.type === 'failed') {
        throw new Error(
          redactSecrets(
            finalEvent.error ||
              `Aider CLI kết thúc với lỗi (exit=${finalEvent.exitCode ?? 'unknown'}).`,
          ),
        )
      }

      const stdout = redactSecrets(finalEvent.stdout ?? '')
      const stderr = redactSecrets(finalEvent.stderr ?? '')
      return {
        source: 'EXTERNAL_CLI',
        provider: 'aider',
        summary:
          stdout.trim().split('\n')[0]?.slice(0, 160) ||
          `Aider CLI (${chosenModel}) hoàn tất ${isApprovedEdit ? 'APPROVED EDIT' : 'READ-ONLY'} (exit 0).`,
        data: isApprovedEdit
          ? {
              mode: 'write_approved',
              model: chosenModel,
              approvalId: task.approvalRequestId,
              approvedTargetPaths: validatedTargetPaths,
            }
          : {
              mode: 'read_only',
              model: chosenModel,
            },
        stdout,
        stderr,
        exitCode: finalEvent.exitCode ?? 0,
        readOnlyEnforced: !isApprovedEdit,
        durationMs: finalEvent.durationMs ?? Date.now() - startMs,
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }
}
