/* ==========================================================================
   Phase 3 · Reliability Policy (Failure Classification, Bounded Retry & Resume)
   --------------------------------------------------------------------------
   - Phân loại lỗi thực tế của CLI/Runtime: timeout, quota, authentication,
     bridge offline, process crash, cancellation, invalid input.
   - Retry có giới hạn chặt (không retry vô hạn).
   - Không retry đối với lỗi xác thực (auth) hoặc hết quota (tránh vòng lặp
     gây lãng phí hoặc khóa tài khoản).
   - Tuyệt đối KHÔNG tự động chuyển sang Agent khác khi lỗi nếu có nguy cơ
     mất ngữ cảnh hoặc sai quyền.
   ========================================================================== */

export type RuntimeFailureKind =
  | 'timeout'
  | 'quota_exceeded'
  | 'auth_failure'
  | 'bridge_offline'
  | 'process_crash'
  | 'cancelled'
  | 'invalid_input'
  | 'unknown'

export interface FailureClassification {
  kind: RuntimeFailureKind
  retryable: boolean
  resumable: boolean
  userActionRequired: string
}

export interface RetryDecision {
  shouldRetry: boolean
  allowAgentFallback: false
  nextAttempt: number
  maxAttempts: number
  backoffMs: number
  reason: string
}

export const DEFAULT_MAX_RETRY_ATTEMPTS = 2
export const HARD_MAX_RETRY_ATTEMPTS = 3

/**
 * Phân loại nguyên nhân lỗi dựa trên thông báo lỗi thực tế và mã thoát tiến trình.
 */
export function classifyRuntimeFailure(
  errorMessage: string,
  exitCode?: number | null,
): FailureClassification {
  const msg = (errorMessage || '').toLowerCase()

  if (msg.includes('task_cancelled') || msg.includes('đã bị hủy') || msg.includes('cancelled')) {
    return {
      kind: 'cancelled',
      retryable: false,
      resumable: true,
      userActionRequired: 'Tác vụ đã bị hủy. Bạn có thể chọn Resume/Retry thủ công khi sẵn sàng.',
    }
  }

  if (
    msg.includes('401') ||
    msg.includes('unauthorized') ||
    msg.includes('authentication') ||
    msg.includes('not logged in') ||
    msg.includes('login required') ||
    msg.includes('invalid api key') ||
    msg.includes('sai x-pduav-bridge-token') ||
    msg.includes('thiếu hoặc sai x-pduav-bridge-token')
  ) {
    return {
      kind: 'auth_failure',
      retryable: false,
      resumable: true,
      userActionRequired: 'Kiểm tra đăng nhập CLI hoặc X-PDUAV-Bridge-Token trước khi chạy lại.',
    }
  }

  if (
    msg.includes('429') ||
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('resource_exhausted') ||
    msg.includes('insufficient_quota') ||
    msg.includes('billing')
  ) {
    return {
      kind: 'quota_exceeded',
      retryable: false,
      resumable: true,
      userActionRequired: 'Đã chạm giới hạn quota/rate-limit. Chờ cấp lại quota trước khi tiếp tục.',
    }
  }

  if (
    msg.includes('econnrefused') ||
    msg.includes('disconnected') ||
    msg.includes('không kết nối được local runtime bridge') ||
    msg.includes('bridge offline') ||
    msg.includes('fetch failed')
  ) {
    return {
      kind: 'bridge_offline',
      retryable: false,
      resumable: true,
      userActionRequired: 'Khởi động Local Runtime Bridge (`node scripts/agent-bridge.mjs`) và nhấn Kết nối, sau đó Resume.',
    }
  }

  if (
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('quá thời gian') ||
    msg.includes('vượt quá timeout') ||
    msg.includes('etimedout')
  ) {
    return {
      kind: 'timeout',
      retryable: true,
      resumable: true,
      userActionRequired: 'Tiến trình vượt quá timeout. Có thể thử lại có giới hạn hoặc chia nhỏ yêu cầu.',
    }
  }

  if (
    msg.includes('thiếu payload') ||
    msg.includes('không hợp lệ') ||
    msg.includes('400') ||
    msg.includes('403')
  ) {
    return {
      kind: 'invalid_input',
      retryable: false,
      resumable: false,
      userActionRequired: 'Kiểm tra lại dữ liệu đầu vào hoặc chính sách quyền truy cập.',
    }
  }

  if (
    (typeof exitCode === 'number' && exitCode !== 0) ||
    msg.includes('crash') ||
    msg.includes('sigkill') ||
    msg.includes('sigterm') ||
    msg.includes('econnreset') ||
    msg.includes('mã lỗi') ||
    msg.includes('lỗi khởi chạy cli')
  ) {
    return {
      kind: 'process_crash',
      retryable: true,
      resumable: true,
      userActionRequired: 'Tiến trình kết thúc bất thường. Có thể thử lại trong giới hạn retry.',
    }
  }

  return {
    kind: 'unknown',
    retryable: false,
    resumable: true,
    userActionRequired: 'Xem chi tiết stderr/logs trước khi quyết định chạy lại.',
  }
}

/**
 * Quyết định retry có giới hạn chặt, tuyệt đối không retry vô hạn và không
 * tự động chuyển sang Agent khác.
 */
export function evaluateRetryDecision(
  classification: FailureClassification,
  attemptsSoFar: number,
  configuredMaxAttempts = DEFAULT_MAX_RETRY_ATTEMPTS,
): RetryDecision {
  const maxAttempts = Math.max(1, Math.min(HARD_MAX_RETRY_ATTEMPTS, configuredMaxAttempts))
  const nextAttempt = attemptsSoFar + 1

  if (!classification.retryable) {
    return {
      shouldRetry: false,
      allowAgentFallback: false,
      nextAttempt,
      maxAttempts,
      backoffMs: 0,
      reason: `Không tự động retry cho lỗi loại "${classification.kind}": ${classification.userActionRequired}`,
    }
  }

  if (attemptsSoFar >= maxAttempts) {
    return {
      shouldRetry: false,
      allowAgentFallback: false,
      nextAttempt,
      maxAttempts,
      backoffMs: 0,
      reason: `Đã đạt giới hạn retry tối đa (${attemptsSoFar}/${maxAttempts}). Không tự chuyển Agent để tránh mất ngữ cảnh/sai quyền.`,
    }
  }

  return {
    shouldRetry: true,
    allowAgentFallback: false,
    nextAttempt,
    maxAttempts,
    backoffMs: 250 * attemptsSoFar,
    reason: `Cho phép retry lần ${nextAttempt}/${maxAttempts} trên cùng Agent cho lỗi "${classification.kind}".`,
  }
}
