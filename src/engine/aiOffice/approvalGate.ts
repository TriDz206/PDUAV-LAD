import type { ApprovalRequest } from './types'

/* ==========================================================================
   Phase 1A · Approval Gate & Workspace Path Guard
   --------------------------------------------------------------------------
   Đảm bảo mọi thao tác ghi file hoặc áp dụng thay đổi có tác động ghi đều
   phải đi qua bước xin xác nhận rõ ràng của người dùng, và không được phép
   trỏ ra ngoài thư mục workspace.
   ========================================================================== */

const FORBIDDEN_SEGMENTS = new Set(['.git', '.ssh', 'node_modules'])

/**
 * Kiểm tra một đường dẫn tương đối có nằm an toàn bên trong workspace hay không.
 * Chặn tuyệt đối đường dẫn tuyệt đối, `..`, ký tự null và thư mục nhạy cảm.
 */
export function validateWorkspaceRelativePath(rawPath: string): {
  valid: boolean
  normalized?: string
  reason?: string
} {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
    return { valid: false, reason: 'Đường dẫn rỗng.' }
  }
  if (rawPath.includes('\0')) {
    return { valid: false, reason: 'Đường dẫn chứa ký tự null không hợp lệ.' }
  }

  const unified = rawPath.replace(/\\/g, '/').trim()
  if (unified.startsWith('/') || unified.startsWith('~') || /^[a-zA-Z]:/.test(unified)) {
    return {
      valid: false,
      reason: `Không cho phép đường dẫn tuyệt đối hoặc ngoài workspace: "${rawPath}".`,
    }
  }

  const segments = unified.split('/').filter((seg) => seg.length > 0 && seg !== '.')
  if (segments.length === 0) {
    return { valid: false, reason: 'Đường dẫn không hợp lệ.' }
  }

  for (const segment of segments) {
    if (segment === '..') {
      return {
        valid: false,
        reason: `Không cho phép truy cập ngược thư mục (..) ngoài workspace: "${rawPath}".`,
      }
    }
    if (FORBIDDEN_SEGMENTS.has(segment) || segment.startsWith('.env')) {
      return {
        valid: false,
        reason: `Không cho phép ghi vào vùng nhạy cảm "${segment}".`,
      }
    }
  }

  return { valid: true, normalized: segments.join('/') }
}

function cloneRequest(req: ApprovalRequest): ApprovalRequest {
  return {
    ...req,
    targetPaths: [...req.targetPaths],
  }
}

export class ApprovalGate {
  private readonly requests = new Map<string, ApprovalRequest>()
  private seq = 0

  requestApproval(params: {
    taskId: string
    agentId?: string
    action: 'file_write' | 'circuit_apply' | 'cli_execute'
    summary: string
    targetPaths?: string[]
  }): { ok: true; request: ApprovalRequest } | { ok: false; error: string } {
    const rawPaths = params.targetPaths ?? []
    const normalizedPaths: string[] = []

    if (params.action === 'file_write') {
      if (rawPaths.length === 0) {
        return {
          ok: false,
          error: 'Yêu cầu ghi file bắt buộc phải khai báo rõ danh sách targetPaths trong workspace.',
        }
      }
      for (const p of rawPaths) {
        const check = validateWorkspaceRelativePath(p)
        if (!check.valid || !check.normalized) {
          return { ok: false, error: check.reason ?? `Đường dẫn không hợp lệ: ${p}` }
        }
        normalizedPaths.push(check.normalized)
      }
    } else {
      for (const p of rawPaths) {
        const check = validateWorkspaceRelativePath(p)
        if (!check.valid || !check.normalized) {
          return { ok: false, error: check.reason ?? `Đường dẫn không hợp lệ: ${p}` }
        }
        normalizedPaths.push(check.normalized)
      }
    }

    this.seq += 1
    const request: ApprovalRequest = {
      id: `apr_${this.seq}`,
      taskId: params.taskId,
      agentId: params.agentId,
      action: params.action,
      summary: params.summary.trim() || `Xác nhận thao tác ${params.action}`,
      targetPaths: normalizedPaths,
      requestedAt: new Date().toISOString(),
      status: 'pending',
    }
    this.requests.set(request.id, request)
    return { ok: true, request: cloneRequest(request) }
  }

  approve(requestId: string, decidedBy: string, reason?: string): ApprovalRequest | undefined {
    const req = this.requests.get(requestId)
    if (!req || req.status !== 'pending') return undefined
    const actor = decidedBy.trim()
    if (!actor) return undefined
    req.status = 'approved'
    req.decidedBy = actor
    req.decidedAt = new Date().toISOString()
    req.reason = reason
    return cloneRequest(req)
  }

  reject(requestId: string, decidedBy: string, reason?: string): ApprovalRequest | undefined {
    const req = this.requests.get(requestId)
    if (!req || req.status !== 'pending') return undefined
    const actor = decidedBy.trim()
    if (!actor) return undefined
    req.status = 'rejected'
    req.decidedBy = actor
    req.decidedAt = new Date().toISOString()
    req.reason = reason ?? 'Người dùng từ chối thao tác ghi.'
    return cloneRequest(req)
  }

  get(requestId: string): ApprovalRequest | undefined {
    const found = this.requests.get(requestId)
    return found ? cloneRequest(found) : undefined
  }

  listPending(): ApprovalRequest[] {
    return Array.from(this.requests.values())
      .filter((r) => r.status === 'pending')
      .map(cloneRequest)
  }

  listAll(): ApprovalRequest[] {
    return Array.from(this.requests.values()).map(cloneRequest)
  }

  isApproved(requestId: string | undefined): boolean {
    if (!requestId) return false
    return this.requests.get(requestId)?.status === 'approved'
  }
}
