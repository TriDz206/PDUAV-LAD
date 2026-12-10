#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/* ==========================================================================
   Phase 1B · PDUAV-LAB Local Runtime Bridge (READ-ONLY / ANALYSIS)
   --------------------------------------------------------------------------
   Cầu nối HTTP + SSE chạy cục bộ trên 127.0.0.1 để giao nhiệm vụ phân tích
   chỉ-đọc (READ-ONLY) tới các CLI thật đã cài sẵn: `agy`, `gemini`, `claude`.

   Các lớp bảo vệ bắt buộc:
   1. Chỉ bind vào 127.0.0.1 (từ chối mọi interface mạng ngoài).
   2. Yêu cầu header `X-PDUAV-Bridge-Token` so khớp bằng `crypto.timingSafeEqual`.
   3. Kiểm soát CORS nghiêm ngặt theo allowlist origin loopback.
   4. Mặc định khóa ở chế độ `read_only`; từ chối mọi yêu cầu ghi file.
   5. Chỉ cho phép 3 binary trong allowlist (`agy`, `gemini`, `claude`),
      spawn với `shell: false` và bộ cờ read-only đã xác minh từ `--help`.
   6. Giữ chặt `cwd` trong `workspaceRoot` (chặn `..` và symlink thoát ra ngoài).
   7. Giới hạn kích thước payload, số tiến trình song song, timeout và hủy
      an toàn cả nhóm tiến trình con (SIGTERM → SIGKILL).
   8. Không giả lập agent, kết quả, tiến độ, log hay trạng thái kết nối.
   ========================================================================== */

const DEFAULT_HOST = '127.0.0.1'
const DEFAULT_PORT = 8787
const MAX_BODY_BYTES = 64 * 1024
const MAX_PROMPT_CHARS = 16_000
const DEFAULT_TIMEOUT_MS = 120_000
const MAX_TIMEOUT_MS = 300_000
const KILL_GRACE_MS = 2_000
const MAX_BUFFER_CHARS = 512 * 1024

const DEFAULT_ALLOWED_ORIGINS = [
  'http://127.0.0.1:5173',
  'http://localhost:5173',
]

export const ALLOWED_PROVIDERS = Object.freeze({
  claude: {
    agentId: 'cli-claude',
    binary: 'claude',
  },
  gemini: {
    agentId: 'cli-gemini',
    binary: 'gemini',
  },
  agy: {
    agentId: 'cli-agy',
    binary: 'agy',
  },
  opencode: {
    agentId: 'cli-opencode',
    binary: 'opencode',
  },
  qwen: {
    agentId: 'cli-qwen',
    binary: 'qwen',
  },
  aider: {
    agentId: 'cli-aider',
    binary: 'aider',
  },
})

export const DEFAULT_OPENCODE_FREE_MODEL = 'opencode/deepseek-v4.1-flash-free'
export const ALLOWED_QWEN_AUTH_TYPES = Object.freeze([
  'qwen-oauth',
  'openai',
  'openai-responses',
  'anthropic',
  'qwen-subscription',
  'gemini',
  'vertex-ai',
])
export const QWEN_FREE_AUTH_TYPES = Object.freeze(['qwen-oauth'])
const QWEN_OAUTH_FREE_MODELS = Object.freeze(['coder-model', 'vision-model', 'qwen3-coder-plus', 'qwen3-coder-flash'])

const READ_ONLY_SYSTEM_GUARD =
  'CHẾ ĐỘ CHỈ ĐỌC / PHÂN TÍCH (PDUAV-LAB READ-ONLY BRIDGE): Tuyệt đối không sửa, tạo, xóa file, không cài đặt gói và không chạy lệnh shell thay đổi hệ thống. Chỉ đọc trong workspace hiện tại và trả về phân tích hoặc đề xuất dạng văn bản.'

const OPENCODE_TASK_GUIDANCE = Object.freeze({
  'coding.read_only': 'Nhiệm vụ CODING (CHỈ ĐỌC): đề xuất đoạn mã/patch tối giản dạng văn bản, không tự sửa file.',
  'frontend.read_only': 'Nhiệm vụ FRONTEND (CHỈ ĐỌC): phân tích React/CSS/UI/UX và đề xuất thay đổi dạng văn bản, không tự sửa file.',
  'refactor.read_only': 'Nhiệm vụ REFACTOR (CHỈ ĐỌC): đề xuất tái cấu trúc sạch, giữ nguyên hành vi, chỉ xuất đề xuất văn bản.',
  'review.read_only': 'Nhiệm vụ CODE REVIEW (CHỈ ĐỌC): chỉ ra bug, rủi ro bảo mật, hiệu năng và điểm cần sửa.',
  'analysis.read_only': 'Nhiệm vụ PHÂN TÍCH (CHỈ ĐỌC): đọc mã nguồn trong workspace và báo cáo trung thực.',
})

/**
 * Kiểm tra model OpenCode có thuộc nhóm miễn phí (`*-free`) hay không
 * nhằm chặn phát sinh API billing ngoài ý muốn.
 */
export function isFreeOpenCodeModel(modelId) {
  return typeof modelId === 'string' && /^opencode\/[a-z0-9._-]+-free$/i.test(modelId.trim())
}

/**
 * Kiểm tra cấu hình chạy Qwen Code CLI có an toàn không phát sinh API billing
 * ngoài ý muốn hay không (mặc định chỉ cho phép `qwen-oauth` free-tier trừ khi
 * người dùng chủ động bật `allowPaidModel: true`).
 */
export function isFreeQwenRequest(options = {}) {
  if (options.allowPaidModel === true) return true
  const authType = typeof options.authType === 'string' ? options.authType.trim() : ''
  if (authType && !QWEN_FREE_AUTH_TYPES.includes(authType)) {
    return false
  }
  if (options.hasPaidAuth === true && authType !== 'qwen-oauth') {
    return false
  }
  const model = typeof options.model === 'string' ? options.model.trim() : ''
  if (
    model &&
    authType !== 'qwen-oauth' &&
    !QWEN_OAUTH_FREE_MODELS.includes(model) &&
    !/-free$/i.test(model)
  ) {
    return false
  }
  return true
}

/**
 * Lọc thông tin nhạy cảm (API key, Bearer token, Bridge token) khỏi log
 * trước khi phát qua SSE hoặc lưu vào bộ đệm.
 */
function redactBridgeSecrets(text) {
  if (typeof text !== 'string' || text.length === 0) return ''
  return text
    .replace(/\b(sk-[a-zA-Z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[0-9A-Za-z]{20,})\b/g, '[REDACTED_SECRET]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{10,}/gi, '$1[REDACTED]')
    .replace(/((?:API_KEY|TOKEN|SECRET|PASSWORD|X-PDUAV-Bridge-Token)\s*[:=]\s*)([^\s'"]+)/gi, '$1[REDACTED]')
}

const DEFAULT_OLLAMA_API_BASE = 'http://127.0.0.1:11434'
const AIDER_FORBIDDEN_SEGMENTS = new Set(['.git', '.ssh', 'node_modules'])

/**
 * Kiểm tra một đường dẫn file mục tiêu (targetPath) nằm hoàn toàn trong workspaceRoot,
 * chặn đường dẫn tuyệt đối, `..`, `.git`, `.env*`, `node_modules` và symlink thoát workspace.
 */
export function resolveSafeWorkspaceFile(workspaceRoot, rawFilePath) {
  const realRoot = fs.realpathSync(path.resolve(workspaceRoot))
  if (typeof rawFilePath !== 'string' || rawFilePath.trim().length === 0 || rawFilePath.includes('\0')) {
    throw new Error('Đường dẫn file mục tiêu không hợp lệ.')
  }
  const unified = rawFilePath.replace(/\\/g, '/').trim()
  if (path.isAbsolute(unified) || unified.startsWith('~') || /^[a-zA-Z]:/.test(unified)) {
    throw new Error(`Không cho phép đường dẫn tuyệt đối ngoài workspace: "${rawFilePath}".`)
  }
  const segments = unified.split('/').filter((s) => s.length > 0 && s !== '.')
  if (segments.length === 0) {
    throw new Error(`Đường dẫn file không hợp lệ: "${rawFilePath}".`)
  }
  for (const seg of segments) {
    if (seg === '..') {
      throw new Error(`Không cho phép truy cập ngược thư mục (..) ngoài workspace: "${rawFilePath}".`)
    }
    if (AIDER_FORBIDDEN_SEGMENTS.has(seg) || seg.startsWith('.env')) {
      throw new Error(`Không cho phép thao tác trên vùng nhạy cảm "${seg}".`)
    }
  }

  const normalizedRel = segments.join('/')
  const absCandidate = path.resolve(realRoot, normalizedRel)
  const relCheck = path.relative(realRoot, absCandidate)
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
    throw new Error(`Đường dẫn "${rawFilePath}" vượt ra ngoài workspace.`)
  }

  // Nếu file hoặc thư mục cha đã tồn tại, kiểm tra realpath chống symlink thoát workspace
  if (fs.existsSync(absCandidate)) {
    const realFile = fs.realpathSync(absCandidate)
    const realRel = path.relative(realRoot, realFile)
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
      throw new Error(`Symlink "${rawFilePath}" trỏ ra ngoài workspace.`)
    }
    if (fs.statSync(realFile).isDirectory()) {
      throw new Error(`"${rawFilePath}" là thư mục, không phải file.`)
    }
  } else {
    const parentDir = path.dirname(absCandidate)
    if (fs.existsSync(parentDir)) {
      const realParent = fs.realpathSync(parentDir)
      const parentRel = path.relative(realRoot, realParent)
      if (parentRel.startsWith('..') || path.isAbsolute(parentRel)) {
        throw new Error(`Thư mục cha của "${rawFilePath}" nằm ngoài workspace.`)
      }
    }
  }

  return { normalizedRel, absPath: absCandidate }
}

/**
 * Xây dựng bộ tham số Aider CLI cho chế độ chỉnh sửa CÓ PHÊ DUYỆT (ApprovalGate),
 * khóa chặt phạm vi chỉnh sửa vào đúng danh sách `targetPaths` đã duyệt và tắt hoàn toàn
 * auto-commit, shell commands, auto-lint, auto-test, history files.
 */
export function buildAiderApprovedEditArgs(prompt, targetPaths, options = {}) {
  if (!Array.isArray(targetPaths) || targetPaths.length === 0) {
    throw Object.assign(
      new Error('Chế độ chỉnh sửa Aider bắt buộc phải khai báo ít nhất một file trong targetPaths đã duyệt.'),
      { statusCode: 400, code: 'TARGET_PATHS_REQUIRED' },
    )
  }
  if (!isFreeAiderRequest(options)) {
    throw Object.assign(
      new Error(
        `Chặn cấu hình Aider CLI có nguy cơ phát sinh API billing (model="${options.model || 'default'}"). Mặc định chỉ cho phép model cục bộ (ollama_chat/*, ollama/*) hoặc *-free trừ khi bật allowPaidModel: true.`,
      ),
      { statusCode: 403, code: 'BILLING_GUARD' },
    )
  }

  const scopedGuard =
    `CHẾ ĐỘ CHỈNH SỬA CÓ PHÊ DUYỆT (Approval ID: ${options.approvalId || 'verified'}): Chỉ chỉnh sửa đúng các file được cấp phép (${targetPaths.join(', ')}). Không chạy lệnh shell, không tự commit git, giữ thay đổi tối giản và chính xác.`

  const args = [
    '--chat-mode',
    'code',
    '--yes-always',
    '--no-auto-commits',
    '--no-dirty-commits',
    '--no-gitignore',
    '--no-auto-lint',
    '--no-auto-test',
    '--no-suggest-shell-commands',
    '--no-detect-urls',
    '--no-pretty',
    '--no-stream',
    '--no-analytics',
    '--no-check-update',
    '--no-show-release-notes',
    '--no-restore-chat-history',
    '--subtree-only',
    '--input-history-file',
    '/dev/null',
    '--chat-history-file',
    '/dev/null',
  ]
  if (typeof options.model === 'string' && options.model.trim()) {
    args.push('--model', options.model.trim())
  }
  for (const relFile of targetPaths) {
    args.push('--file', relFile)
  }
  args.push('--message', `${scopedGuard}\n\n${prompt}`)
  return args
}

/**
 * Kiểm tra cấu hình chạy Aider CLI có tránh phát sinh API billing ngoài ý muốn
 * hay không (mặc định chỉ cho phép model cục bộ `ollama/*`, `ollama_chat/*`,
 * `lm_studio/*` hoặc `*-free` trừ khi người dùng chủ động bật `allowPaidModel: true`).
 */
export function isFreeAiderRequest(options = {}) {
  if (options.allowPaidModel === true) return true
  const model = typeof options.model === 'string' ? options.model.trim() : ''
  const isLocalOrFreeModel =
    model.length > 0 &&
    (/^(ollama|ollama_chat|lm_studio)\//i.test(model) || /[:-]free$/i.test(model))
  if (isLocalOrFreeModel) return true
  if (options.hasPaidAuth === true) return false
  if (model.length > 0) return false
  return options.hasLocalProvider === true
}

/**
 * Xây dựng bộ tham số CLI chỉ-đọc (READ-ONLY) dựa trên cờ đã xác minh
 * trực tiếp từ `--help` của `claude`, `gemini`, `agy`, `opencode`, `qwen` và `aider`.
 */
export function buildReadOnlyCliArgs(provider, prompt, options = {}) {
  const taskNote =
    options.capability && OPENCODE_TASK_GUIDANCE[options.capability]
      ? `\n${OPENCODE_TASK_GUIDANCE[options.capability]}`
      : ''
  const guardedPrompt = `${READ_ONLY_SYSTEM_GUARD}${taskNote}\n\n${prompt}`

  if (provider === 'claude') {
    return [
      '-p',
      guardedPrompt,
      '--output-format',
      'text',
      '--restricted',
      '--permission-mode',
      'plan',
      '--tools',
      'Read,Grep,Glob',
      '--disallowedTools',
      'Bash,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch',
    ]
  }

  if (provider === 'gemini') {
    return [
      '-p',
      guardedPrompt,
      '--approval-mode',
      'plan',
      '-o',
      'text',
    ]
  }

  if (provider === 'agy') {
    return [
      '--print',
      guardedPrompt,
      '--mode',
      'plan',
      '--sandbox',
      '--output-format',
      'text',
    ]
  }

  if (provider === 'opencode') {
    const selectedModel =
      typeof options.model === 'string' && options.model.trim()
        ? options.model.trim()
        : DEFAULT_OPENCODE_FREE_MODEL

    if (!isFreeOpenCodeModel(selectedModel) && options.allowPaidModel !== true) {
      throw Object.assign(
        new Error(
          `Chặn model trả phí/chưa xác nhận miễn phí "${selectedModel}" để tránh phát sinh API billing ngoài ý muốn. Hãy chọn model *-free từ opencode models.`,
        ),
        { statusCode: 403, code: 'BILLING_GUARD' },
      )
    }

    // Xác minh từ `opencode run --help` & `opencode debug agents`:
    // `--agent plan` là primary agent Read-Only, `--archived` tránh làm rác lịch sử phiên,
    // TUYỆT ĐỐI không truyền `--auto`.
    return [
      'run',
      '--agent',
      'plan',
      '--archived',
      '--format',
      'default',
      '--model',
      selectedModel,
      guardedPrompt,
    ]
  }

  if (provider === 'qwen') {
    const authType = typeof options.authType === 'string' ? options.authType.trim() : ''
    if (authType && !ALLOWED_QWEN_AUTH_TYPES.includes(authType)) {
      throw Object.assign(
        new Error(`--auth-type không hợp lệ cho Qwen Code CLI: "${authType}".`),
        { statusCode: 400, code: 'INVALID_AUTH_TYPE' },
      )
    }

    if (!isFreeQwenRequest(options)) {
      throw Object.assign(
        new Error(
          `Chặn cấu hình Qwen Code CLI có nguy cơ phát sinh API billing (authType="${authType || 'auto'}", model="${options.model || 'default'}"). Mặc định chỉ cho phép qwen-oauth free-tier trừ khi bật allowPaidModel: true.`,
        ),
        { statusCode: 403, code: 'BILLING_GUARD' },
      )
    }

    // Xác minh trực tiếp từ `qwen --help` (v0.29.3):
    // - `--approval-mode plan`: "Analyze only, do not modify files or execute commands"
    // - `--output-format text`: xuất stdout dạng văn bản chuẩn
    // - `--chat-recording=false`: không ghi lịch sử phiên ra đĩa khi Bridge READ-ONLY
    // - `--max-session-turns 10`: giới hạn lượt chạy không giám sát
    // - `-- <prompt>`: truyền positional prompt (không dùng -p đã deprecated)
    // - TUYỆT ĐỐI không truyền -y / --yolo / auto-edit / auto / --allowed-tools
    const args = [
      '--approval-mode',
      'plan',
      '--output-format',
      'text',
      '--chat-recording=false',
      '--max-session-turns',
      '10',
    ]
    if (authType) {
      args.push('--auth-type', authType)
    }
    if (typeof options.model === 'string' && options.model.trim()) {
      args.push('--model', options.model.trim())
    }
    args.push('--', guardedPrompt)
    return args
  }

  if (provider === 'aider') {
    if (!isFreeAiderRequest(options)) {
      throw Object.assign(
        new Error(
          `Chặn cấu hình Aider CLI có nguy cơ phát sinh API billing (model="${options.model || 'default'}"). Mặc định chỉ cho phép model cục bộ (ollama/*) hoặc *-free trừ khi bật allowPaidModel: true.`,
        ),
        { statusCode: 403, code: 'BILLING_GUARD' },
      )
    }

    // Xác minh trực tiếp từ `aider --help` & `aider/coders/ask_coder.py` (v0.86.2):
    // - `--chat-mode ask`: gọi LLM thật ở chế độ hỏi đáp/phân tích KHÔNG sửa file
    //   (KHÔNG dùng --dry-run làm giả bằng chứng LLM hoạt động).
    // - `--no-auto-commits --no-dirty-commits --no-gitignore`: không ghi git/.gitignore
    // - `--no-auto-lint --no-auto-test --no-suggest-shell-commands --no-detect-urls`: không chạy shell/mạng ngoài
    // - `--input-history-file /dev/null --chat-history-file /dev/null`: không tạo file .aider.* trong repo
    // - `--no-pretty --no-stream --no-analytics --no-check-update --no-show-release-notes --no-restore-chat-history --subtree-only`
    // - `--message <prompt>`: chạy 1 lượt không tương tác rồi thoát
    // - TUYỆT ĐỐI không truyền --yes-always, --apply, --commit, --file hay API key trên argv
    const args = [
      '--chat-mode',
      'ask',
      '--no-auto-commits',
      '--no-dirty-commits',
      '--no-gitignore',
      '--no-auto-lint',
      '--no-auto-test',
      '--no-suggest-shell-commands',
      '--no-detect-urls',
      '--no-pretty',
      '--no-stream',
      '--no-analytics',
      '--no-check-update',
      '--no-show-release-notes',
      '--no-restore-chat-history',
      '--subtree-only',
      '--input-history-file',
      '/dev/null',
      '--chat-history-file',
      '/dev/null',
    ]
    if (typeof options.model === 'string' && options.model.trim()) {
      args.push('--model', options.model.trim())
    }
    if (Array.isArray(options.readOnlyFiles)) {
      for (const rf of options.readOnlyFiles) {
        if (typeof rf === 'string' && rf.trim()) {
          args.push('--read', rf.trim())
        }
      }
    }
    args.push('--message', guardedPrompt)
    return args
  }

  throw new Error(`Provider không nằm trong allowlist: "${provider}"`)
}

/**
 * Kiểm tra Origin thuộc danh sách loopback được phép.
 */
export function isOriginAllowed(origin, allowedOrigins = DEFAULT_ALLOWED_ORIGINS) {
  if (!origin) return true // Request từ CLI/Node không gửi Origin header
  return allowedOrigins.includes(origin)
}

/**
 * Kiểm tra và chuẩn hóa thư mục làm việc phải nằm hoàn toàn bên trong `workspaceRoot`
 * (chống `..`, đường dẫn tuyệt đối và symlink thoát workspace).
 */
export function resolveSafeWorkspaceDir(workspaceRoot, workingSubdir) {
  const realRoot = fs.realpathSync(path.resolve(workspaceRoot))
  if (!workingSubdir) return realRoot

  if (typeof workingSubdir !== 'string' || workingSubdir.includes('\0')) {
    throw new Error('workingSubdir không hợp lệ.')
  }
  if (path.isAbsolute(workingSubdir) || workingSubdir.startsWith('~')) {
    throw new Error('Không cho phép đường dẫn tuyệt đối ngoài workspace.')
  }

  const candidate = path.resolve(realRoot, workingSubdir)
  const relCandidate = path.relative(realRoot, candidate)
  if (relCandidate.startsWith('..') || path.isAbsolute(relCandidate)) {
    throw new Error(`Đường dẫn "${workingSubdir}" vượt ra ngoài workspace.`)
  }

  if (!fs.existsSync(candidate)) {
    throw new Error(`Thư mục con không tồn tại trong workspace: "${workingSubdir}".`)
  }
  const realTarget = fs.realpathSync(candidate)
  const relReal = path.relative(realRoot, realTarget)
  if (relReal.startsWith('..') || path.isAbsolute(relReal)) {
    throw new Error(`Symlink "${workingSubdir}" trỏ ra ngoài workspace.`)
  }
  if (!fs.statSync(realTarget).isDirectory()) {
    throw new Error(`"${workingSubdir}" không phải là thư mục.`)
  }
  return realTarget
}

function safeTokenEquals(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false
  const bufA = Buffer.from(provided, 'utf8')
  const bufB = Buffer.from(expected, 'utf8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

function locateBinary(binaryName) {
  const res = spawnSync('which', [binaryName], {
    encoding: 'utf8',
    timeout: 3000,
    shell: false,
  })
  if (res.status === 0) {
    const found = (res.stdout || '').trim().split('\n')[0]
    if (found) return found
  }

  const home = os.homedir()
  const extraDirs = [
    path.join(home, '.opencode', 'bin'),
    path.join(home, '.local', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    '/usr/local/bin',
  ]
  for (const dir of extraDirs) {
    const candidate = path.join(dir, binaryName)
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch {
      // continue searching
    }
  }
  return null
}

function readBinaryVersion(binaryPath) {
  const res = spawnSync(binaryPath, ['--version'], {
    encoding: 'utf8',
    timeout: 5000,
    shell: false,
  })
  if (res.status !== 0) return undefined
  const line = `${res.stdout || ''}\n${res.stderr || ''}`
    .split('\n')
    .map((s) => s.trim())
    .find(Boolean)
  return line
}

/**
 * Thăm dò danh sách model & trạng thái xác thực cục bộ của OpenCode
 * bằng `opencode auth list` và `opencode models` (0 lệnh gọi LLM, 0 chi phí API).
 */
export function probeOpenCodeMetadata(binaryPath) {
  const authRes = spawnSync(binaryPath, ['auth', 'list'], {
    encoding: 'utf8',
    timeout: 6000,
    shell: false,
  })
  const authRaw = `${authRes.stdout || ''}\n${authRes.stderr || ''}`.trim()
  const hasNoAuth = /no authenticated integrations/i.test(authRaw) || authRaw.length === 0
  const authenticatedProviders = hasNoAuth
    ? []
    : authRaw
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && !/^credentials|^integrations/i.test(line))
        .map((line) => line.replace(/(sk-|AIza|ghp_|token=|key=)[^\s]+/gi, '$1[REDACTED]'))
        .slice(0, 10)

  const modelsRes = spawnSync(binaryPath, ['models'], {
    encoding: 'utf8',
    timeout: 8000,
    shell: false,
  })
  const availableModels =
    modelsRes.status === 0
      ? (modelsRes.stdout || '')
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => /^[a-z0-9._-]+\/[a-z0-9._#-]+$/i.test(line))
      : []

  const freeModels = availableModels.filter((m) => isFreeOpenCodeModel(m))
  const defaultModel = freeModels.includes(DEFAULT_OPENCODE_FREE_MODEL)
    ? DEFAULT_OPENCODE_FREE_MODEL
    : freeModels[0]

  const authStatus =
    authenticatedProviders.length > 0
      ? 'verified'
      : freeModels.length > 0
        ? 'free_tier_only'
        : 'auth_required'

  return {
    availableModels,
    freeModels,
    defaultModel,
    authenticatedProviders,
    authStatus,
  }
}

/**
 * Thăm dò cấu hình xác thực & model cục bộ thực tế của Qwen Code CLI v0.29.3
 * từ `~/.qwen/settings.json`, `~/.qwen/oauth_creds.json` và biến môi trường
 * (CHỈ kiểm tra tồn tại & metadata không nhạy cảm, tuyệt đối KHÔNG đọc/in secret,
 * KHÔNG gọi inference LLM và KHÔNG phát sinh API billing).
 */
export function probeQwenMetadata(options = {}) {
  const homeDir = options.homeDir ?? os.homedir()
  const env = options.env ?? process.env
  const qwenDir = path.join(homeDir, '.qwen')
  const settingsPath = path.join(qwenDir, 'settings.json')
  const oauthPath = path.join(qwenDir, 'oauth_creds.json')

  const authenticatedProviders = []
  const availableModelsSet = new Set()
  let configuredAuthType
  let configuredModel
  let hasOAuth = false
  let hasPaidAuth = false

  try {
    if (fs.existsSync(oauthPath) && fs.statSync(oauthPath).size > 2) {
      hasOAuth = true
      authenticatedProviders.push('qwen-oauth')
    }
  } catch {
    // ignore fs read errors
  }

  try {
    if (fs.existsSync(settingsPath)) {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
      const selectedType =
        parsed?.security?.auth?.selectedType ||
        parsed?.selectedAuthType ||
        parsed?.authType
      if (typeof selectedType === 'string' && selectedType.trim()) {
        configuredAuthType = selectedType.trim()
        if (configuredAuthType === 'qwen-oauth') {
          if (hasOAuth && !authenticatedProviders.includes('qwen-oauth')) {
            authenticatedProviders.push('qwen-oauth')
          }
        } else if (ALLOWED_QWEN_AUTH_TYPES.includes(configuredAuthType)) {
          authenticatedProviders.push(configuredAuthType)
          hasPaidAuth = true
        }
      }

      const modelName =
        (typeof parsed?.model?.name === 'string' && parsed.model.name.trim()) ||
        (typeof parsed?.model === 'string' && parsed.model.trim()) ||
        undefined
      if (modelName) {
        configuredModel = modelName
        availableModelsSet.add(modelName)
      }

      const providersMap = parsed?.modelProviders
      if (providersMap && typeof providersMap === 'object') {
        for (const list of Object.values(providersMap)) {
          if (!Array.isArray(list)) continue
          for (const entry of list) {
            if (typeof entry === 'string' && entry.trim()) {
              availableModelsSet.add(entry.trim())
            } else if (entry && typeof entry.id === 'string' && entry.id.trim()) {
              availableModelsSet.add(entry.id.trim())
            }
          }
        }
      }
    }
  } catch {
    // Malformed or unreadable settings.json — report honestly without guessing
  }

  const paidEnvChecks = [
    ['DASHSCOPE_API_KEY', 'env:DASHSCOPE_API_KEY'],
    ['QWEN_API_KEY', 'env:QWEN_API_KEY'],
    ['OPENAI_API_KEY', 'env:OPENAI_API_KEY'],
    ['ANTHROPIC_API_KEY', 'env:ANTHROPIC_API_KEY'],
    ['GEMINI_API_KEY', 'env:GEMINI_API_KEY'],
  ]
  for (const [key, label] of paidEnvChecks) {
    if (typeof env[key] === 'string' && env[key].trim().length > 0) {
      hasPaidAuth = true
      if (!authenticatedProviders.includes(label)) {
        authenticatedProviders.push(label)
      }
    }
  }

  for (const modelEnv of ['QWEN_MODEL', 'OPENAI_MODEL', 'ANTHROPIC_MODEL']) {
    const val = env[modelEnv]
    if (typeof val === 'string' && val.trim().length > 0) {
      availableModelsSet.add(val.trim())
      if (!configuredModel) configuredModel = val.trim()
    }
  }

  const freeModels = hasOAuth ? [...QWEN_OAUTH_FREE_MODELS] : []
  for (const fm of freeModels) {
    availableModelsSet.add(fm)
  }

  const availableModels = Array.from(availableModelsSet)
  const defaultModel = configuredModel || (hasOAuth ? 'coder-model' : undefined)

  const authStatus = hasPaidAuth
    ? 'verified'
    : hasOAuth
      ? 'free_tier_only'
      : 'auth_required'

  return {
    availableModels,
    freeModels,
    defaultModel,
    authenticatedProviders,
    configuredAuthType,
    hasOAuth,
    hasPaidAuth,
    authStatus,
  }
}

/**
 * Thăm dò danh sách model cục bộ thật từ `ollama list` (nếu `ollama` đã được cài).
 * Tuyệt đối không tải model và không đăng ký model chưa tồn tại.
 */
export function probeLocalOllamaModels() {
  const ollamaBin = locateBinary('ollama')
  if (!ollamaBin) {
    return { ollamaInstalled: false, ollamaReachable: false, models: [] }
  }
  const res = spawnSync(ollamaBin, ['list'], {
    encoding: 'utf8',
    timeout: 4000,
    shell: false,
  })
  if (res.status !== 0) {
    return { ollamaInstalled: true, ollamaReachable: false, models: [] }
  }
  const lines = (res.stdout || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const models = []
  for (const line of lines) {
    if (/^NAME\s+ID\s+SIZE/i.test(line)) continue
    const firstCol = line.split(/\s+/)[0]
    if (firstCol && /^[a-zA-Z0-9._:/-]+$/.test(firstCol)) {
      models.push(`ollama_chat/${firstCol}`)
    }
  }
  return { ollamaInstalled: true, ollamaReachable: true, models }
}

/**
 * Thăm dò cấu hình model & xác thực cục bộ thực tế của Aider CLI v0.86.2
 * từ Ollama cục bộ (`ollama list`), `~/.aider.conf.yml`, `<workspace>/.aider.conf.yml`,
 * `<workspace>/.env` và biến môi trường.
 * Phân biệt rõ: `local_model`, `api_model`, `model_unavailable`, `auth_required`.
 * TUYỆT ĐỐI KHÔNG đọc/lưu/xuất giá trị API key, KHÔNG tải model, KHÔNG gọi LLM.
 */
export function probeAiderMetadata(options = {}) {
  const homeDir = options.homeDir ?? os.homedir()
  const workspaceRoot = options.workspaceRoot ?? process.cwd()
  const env = options.env ?? process.env
  const ollamaInfo =
    typeof options.probeOllamaFn === 'function'
      ? options.probeOllamaFn()
      : probeLocalOllamaModels()

  const authenticatedProviders = []
  const availableModelsSet = new Set()
  const freeModelsSet = new Set()
  let configuredModel
  let hasPaidAuth = false
  let hasLocalProvider = false
  let hasExplicitLocalBase = false

  const addProvider = (label) => {
    if (!authenticatedProviders.includes(label)) {
      authenticatedProviders.push(label)
    }
  }

  // 1) Ollama cục bộ thực tế (chỉ đăng ký model thực có trong `ollama list`)
  if (ollamaInfo?.ollamaInstalled) {
    if (Array.isArray(ollamaInfo.models) && ollamaInfo.models.length > 0) {
      hasLocalProvider = true
      addProvider('ollama:local')
      for (const m of ollamaInfo.models) {
        const normalized = m.startsWith('ollama_chat/') || m.startsWith('ollama/') ? m : `ollama_chat/${m}`
        availableModelsSet.add(normalized)
        freeModelsSet.add(normalized)
        if (!configuredModel) configuredModel = normalized
      }
    }
  }

  // 2) Kiểm tra các biến môi trường hỗ trợ bởi Aider/LiteLLM (chỉ kiểm tra có giá trị, KHÔNG đọc/in giá trị)
  const paidEnvMap = [
    ['OPENAI_API_KEY', 'env:OPENAI_API_KEY'],
    ['ANTHROPIC_API_KEY', 'env:ANTHROPIC_API_KEY'],
    ['GEMINI_API_KEY', 'env:GEMINI_API_KEY'],
    ['DEEPSEEK_API_KEY', 'env:DEEPSEEK_API_KEY'],
    ['OPENROUTER_API_KEY', 'env:OPENROUTER_API_KEY'],
    ['GROQ_API_KEY', 'env:GROQ_API_KEY'],
    ['MISTRAL_API_KEY', 'env:MISTRAL_API_KEY'],
    ['XAI_API_KEY', 'env:XAI_API_KEY'],
    ['AZURE_API_KEY', 'env:AZURE_API_KEY'],
    ['COHERE_API_KEY', 'env:COHERE_API_KEY'],
  ]
  for (const [key, label] of paidEnvMap) {
    if (typeof env[key] === 'string' && env[key].trim().length > 0) {
      hasPaidAuth = true
      addProvider(label)
    }
  }

  if (typeof env.OLLAMA_API_BASE === 'string' && env.OLLAMA_API_BASE.trim().length > 0) {
    hasExplicitLocalBase = true
    addProvider('env:OLLAMA_API_BASE')
  }
  if (typeof env.LM_STUDIO_API_BASE === 'string' && env.LM_STUDIO_API_BASE.trim().length > 0) {
    hasExplicitLocalBase = true
    addProvider('env:LM_STUDIO_API_BASE')
  }

  if (typeof env.AIDER_MODEL === 'string' && env.AIDER_MODEL.trim().length > 0) {
    const m = env.AIDER_MODEL.trim()
    configuredModel = m
    availableModelsSet.add(m)
    if (/^(ollama|ollama_chat|lm_studio)\//i.test(m) || /[:-]free$/i.test(m)) {
      freeModelsSet.add(m)
      hasLocalProvider = true
    }
  }

  // 3) Đọc chỉ các dòng không nhạy cảm trong .aider.conf.yml (chỉ lấy `model:` hoặc kiểm tra có key cấu hình)
  const confPaths = [
    path.join(homeDir, '.aider.conf.yml'),
    path.join(workspaceRoot, '.aider.conf.yml'),
  ]
  for (const confPath of confPaths) {
    try {
      if (!fs.existsSync(confPath)) continue
      const lines = fs.readFileSync(confPath, 'utf8').split('\n')
      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line || line.startsWith('#')) continue
        const modelMatch = /^model\s*:\s*['"]?([a-zA-Z0-9._:/-]+)['"]?/.exec(line)
        if (modelMatch && modelMatch[1]) {
          const m = modelMatch[1].trim()
          configuredModel = configuredModel || m
          availableModelsSet.add(m)
          if (/^(ollama|ollama_chat|lm_studio)\//i.test(m) || /[:-]free$/i.test(m)) {
            freeModelsSet.add(m)
            hasLocalProvider = true
          }
        }
        if (/^(openai-api-key|anthropic-api-key|api-key)\s*:\s*\S+/i.test(line)) {
          hasPaidAuth = true
          addProvider('config:.aider.conf.yml')
        }
      }
    } catch {
      // ignore unreadable config
    }
  }

  // 4) Kiểm tra tên khóa (KHÔNG lưu giá trị) trong <workspace>/.env nếu tồn tại
  try {
    const dotenvPath = path.join(workspaceRoot, '.env')
    if (fs.existsSync(dotenvPath)) {
      const lines = fs.readFileSync(dotenvPath, 'utf8').split('\n')
      const paidKeyNames = new Set(paidEnvMap.map(([k]) => k))
      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line || line.startsWith('#')) continue
        const eqIdx = line.indexOf('=')
        if (eqIdx <= 0) continue
        const keyName = line.slice(0, eqIdx).trim()
        const hasValue = line.slice(eqIdx + 1).trim().length > 0
        if (!hasValue) continue
        if (paidKeyNames.has(keyName)) {
          hasPaidAuth = true
          addProvider(`.env:${keyName}`)
        } else if (keyName === 'OLLAMA_API_BASE' || keyName === 'LM_STUDIO_API_BASE') {
          hasExplicitLocalBase = true
          addProvider(`.env:${keyName}`)
        } else if (keyName === 'AIDER_MODEL') {
          const m = line.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '')
          if (m && /^[a-zA-Z0-9._:/-]+$/.test(m)) {
            configuredModel = configuredModel || m
            availableModelsSet.add(m)
            if (/^(ollama|ollama_chat|lm_studio)\//i.test(m) || /[:-]free$/i.test(m)) {
              freeModelsSet.add(m)
              hasLocalProvider = true
            }
          }
        }
      }
    }
  } catch {
    // ignore unreadable .env
  }

  const availableModels = Array.from(availableModelsSet)
  const freeModels = Array.from(freeModelsSet)
  const hasRealLocalModels = freeModels.length > 0
  const hasAnyModel = availableModels.length > 0

  let modelSource
  let authStatus
  let readinessState
  let setupHint

  if (hasRealLocalModels) {
    modelSource = 'local_model'
    authStatus = hasPaidAuth ? 'verified' : 'free_tier_only'
    readinessState = 'installed' // Chưa gọi LLM thật -> KHÔNG tự nhận 'ready'
    setupHint = `Đã phát hiện model cục bộ (${freeModels[0]}). Bấm "Xác minh LLM thật" để chuyển sang Ready.`
  } else if (hasPaidAuth && hasAnyModel) {
    modelSource = 'api_model'
    authStatus = 'verified'
    readinessState = 'installed' // Chưa gọi LLM thật -> KHÔNG tự nhận 'ready'
    setupHint = `Đã cấu hình API provider (${authenticatedProviders.join(', ')}) và model (${availableModels[0]}). Bấm "Xác minh LLM thật" (có chọn đồng ý billing) để chuyển sang Ready.`
  } else if (ollamaInfo?.ollamaInstalled || hasExplicitLocalBase || hasPaidAuth) {
    modelSource = 'model_unavailable'
    authStatus = 'model_unavailable'
    readinessState = 'model_unavailable'
    setupHint = ollamaInfo?.ollamaInstalled
      ? 'Ollama đã cài nhưng chưa có model nào (ollama list trống). Chạy `ollama pull qwen2.5-coder:7b` rồi đặt `OLLAMA_API_BASE=http://127.0.0.1:11434` và `AIDER_MODEL=ollama_chat/qwen2.5-coder:7b` (xem https://aider.chat/docs/llms/ollama.html).'
      : hasExplicitLocalBase
        ? 'Đã đặt OLLAMA_API_BASE/LM_STUDIO_API_BASE nhưng chưa chỉ định model tồn tại. Hãy khai báo `AIDER_MODEL=ollama_chat/<model>` hoặc kéo model trong Ollama.'
        : 'Đã phát hiện API key nhưng chưa khai báo model cụ thể (`AIDER_MODEL` hoặc `model:` trong ~/.aider.conf.yml).'
  } else {
    modelSource = 'auth_required'
    authStatus = 'auth_required'
    readinessState = 'auth_required'
    setupHint =
      'Chưa cài Ollama local và chưa cấu hình API credentials. Thiết lập Ollama (https://aider.chat/docs/llms/ollama.html): cài Ollama → `ollama pull <model>` → `export OLLAMA_API_BASE=http://127.0.0.1:11434` → `export AIDER_MODEL=ollama_chat/<model>`, hoặc cấu hình API key trong ~/.aider.conf.yml / shell chạy Bridge.'
  }

  return {
    availableModels,
    freeModels,
    defaultModel: configuredModel || freeModels[0] || availableModels[0],
    authenticatedProviders,
    hasPaidAuth,
    hasLocalProvider: hasLocalProvider || hasRealLocalModels,
    ollamaInstalled: Boolean(ollamaInfo?.ollamaInstalled),
    ollamaReachable: Boolean(ollamaInfo?.ollamaReachable),
    modelSource,
    authStatus,
    readinessState,
    setupHint,
  }
}

/**
 * Thăm dò thực tế các CLI trong allowlist (`agy`, `gemini`, `claude`, `opencode`, `qwen`, `aider`) trên máy.
 * Không gọi LLM để tránh phát sinh chi phí/side-effect và không bịa trạng thái auth.
 */
export function probeCliProviders() {
  return Object.entries(ALLOWED_PROVIDERS).map(([provider, spec]) => {
    const binaryPath = locateBinary(spec.binary)
    if (!binaryPath) {
      return {
        id: spec.agentId,
        provider,
        binaryFound: false,
        status: 'unavailable',
        authStatus: 'unavailable',
        readOnlyEnforced: true,
        note: `Không tìm thấy binary "${spec.binary}" trong PATH hoặc thư mục CLI cục bộ.`,
      }
    }
    const version = readBinaryVersion(binaryPath)

    if (provider === 'opencode') {
      const meta = probeOpenCodeMetadata(binaryPath)
      const usable = meta.freeModels.length > 0 || meta.authenticatedProviders.length > 0
      return {
        id: spec.agentId,
        provider,
        binaryFound: true,
        binaryPath,
        version,
        status: usable ? 'idle' : 'unavailable',
        authStatus: meta.authStatus,
        readOnlyEnforced: true,
        availableModels: meta.availableModels,
        freeModels: meta.freeModels,
        defaultModel: meta.defaultModel,
        authenticatedProviders: meta.authenticatedProviders,
        note:
          meta.authenticatedProviders.length > 0
            ? `EXTERNAL_CLI · READ-ONLY (--agent plan) · ${version || 'opencode'} · ${meta.authenticatedProviders.length} integration đã xác thực`
            : meta.freeModels.length > 0
              ? `EXTERNAL_CLI · READ-ONLY (--agent plan) · ${version || 'opencode'} · Chưa đăng nhập API trả phí; chỉ mở ${meta.freeModels.length} model *-free (0 chi phí billing)`
              : `OpenCode đã cài (${version || 'opencode'}) nhưng chưa có model khả dụng hoặc chưa xác thực.`,
      }
    }

    if (provider === 'qwen') {
      const meta = probeQwenMetadata()
      const usable = meta.authStatus !== 'auth_required'
      return {
        id: spec.agentId,
        provider,
        binaryFound: true,
        binaryPath,
        version,
        status: usable ? 'idle' : 'unavailable',
        authStatus: meta.authStatus,
        readOnlyEnforced: true,
        availableModels: meta.availableModels,
        freeModels: meta.freeModels,
        defaultModel: meta.defaultModel,
        authenticatedProviders: meta.authenticatedProviders,
        hasPaidAuth: meta.hasPaidAuth,
        note:
          meta.authStatus === 'free_tier_only'
            ? `EXTERNAL_CLI · READ-ONLY (--approval-mode plan) · qwen v${version || '?'} · Đã xác thực qwen-oauth (free-tier, 0 billing)`
            : meta.authStatus === 'verified'
              ? `EXTERNAL_CLI · READ-ONLY (--approval-mode plan) · qwen v${version || '?'} · Đã cấu hình provider (${meta.authenticatedProviders.join(', ')}); mặc định khóa billing guard`
              : `Qwen Code CLI v${version || '?'} đã phát hiện (${binaryPath}) nhưng chưa xác thực (không có ~/.qwen/oauth_creds.json, ~/.qwen/settings.json hay API key). Chưa sẵn sàng chạy (0 billing).`,
      }
    }

    if (provider === 'aider') {
      const meta = probeAiderMetadata()
      const usable =
        meta.readinessState !== 'auth_required' && meta.readinessState !== 'model_unavailable'
      return {
        id: spec.agentId,
        provider,
        binaryFound: true,
        binaryPath,
        version,
        status: usable ? 'idle' : 'unavailable',
        authStatus: meta.authStatus,
        readOnlyEnforced: true,
        availableModels: meta.availableModels,
        freeModels: meta.freeModels,
        defaultModel: meta.defaultModel,
        authenticatedProviders: meta.authenticatedProviders,
        hasPaidAuth: meta.hasPaidAuth,
        hasLocalProvider: meta.hasLocalProvider,
        modelSource: meta.modelSource,
        readinessState: meta.readinessState,
        llmVerified: false,
        llmVerifiedAt: null,
        setupHint: meta.setupHint,
        note:
          meta.modelSource === 'local_model'
            ? `EXTERNAL_CLI · ${version || 'aider'} · Local Ollama (${meta.defaultModel}) · Installed (chưa xác minh LLM thật)`
            : meta.modelSource === 'api_model'
              ? `EXTERNAL_CLI · ${version || 'aider'} · API Provider (${meta.authenticatedProviders.join(', ')}) · Installed (chưa xác minh LLM thật)`
              : meta.modelSource === 'model_unavailable'
                ? `Aider CLI (${version || 'aider'}) đã cài nhưng thiếu model (${meta.setupHint})`
                : `Aider CLI (${version || 'aider'}) đã phát hiện tại ${binaryPath} nhưng chưa cấu hình model/xác thực (Auth Required).`,
      }
    }

    return {
      id: spec.agentId,
      provider,
      binaryFound: true,
      binaryPath,
      version,
      status: 'idle',
      authStatus: 'unverified_until_run',
      readOnlyEnforced: true,
      note: `EXTERNAL_CLI · READ-ONLY (${version || spec.binary}) · Xác thực đăng nhập khi thực thi`,
    }
  })
}

function terminateChildGroup(child) {
  if (!child || child.exitCode !== null || child.killed) return
  try {
    if (process.platform !== 'win32' && child.pid) {
      process.kill(-child.pid, 'SIGTERM')
    } else {
      child.kill('SIGTERM')
    }
  } catch {
    try {
      child.kill('SIGTERM')
    } catch {
      // Tiến trình đã thoát.
    }
  }

  const timer = setTimeout(() => {
    if (child.exitCode !== null) return
    try {
      if (process.platform !== 'win32' && child.pid) {
        process.kill(-child.pid, 'SIGKILL')
      } else {
        child.kill('SIGKILL')
      }
    } catch {
      // Tiến trình đã thoát.
    }
  }, KILL_GRACE_MS)
  timer.unref()
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  })
  res.end(body)
}

async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > maxBytes) {
        reject(Object.assign(new Error('Payload vượt quá giới hạn 64 KB.'), { statusCode: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw.trim()) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(Object.assign(new Error('JSON không hợp lệ.'), { statusCode: 400 }))
      }
    })
    req.on('error', reject)
  })
}

/**
 * Tạo HTTP + SSE Local Runtime Bridge server.
 * Hỗ trợ truyền options tùy chỉnh cho kiểm thử tích hợp (ví dụ port 0, token riêng).
 */
export function createBridgeServer(options = {}) {
  const host = options.host ?? DEFAULT_HOST
  if (host !== '127.0.0.1') {
    throw new Error(`Bảo mật: Local Runtime Bridge chỉ được phép bind vào 127.0.0.1, không phải "${host}".`)
  }

  const workspaceRoot = fs.realpathSync(path.resolve(options.workspaceRoot ?? process.cwd()))
  const token = options.token || crypto.randomBytes(32).toString('hex')
  const allowedOrigins = options.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS
  const maxConcurrent = Math.max(1, Math.min(4, options.maxConcurrent ?? 2))
  const defaultTimeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(1_000, options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS))
  const probeFn = options.probeFn ?? probeCliProviders
  const spawnImpl = options.spawnImpl ?? spawn

  /** @type {Map<string, any>} */
  const runs = new Map()
  let aiderVerifying = false
  const aiderVerification = {
    verified: false,
    verifiedAt: null,
    verifiedModel: null,
    lastError: null,
  }

  const activeRunCount = () => {
    let count = 0
    for (const run of runs.values()) {
      if (run.status === 'running') count += 1
    }
    return count
  }

  const hasActiveRunForProvider = (providerName) => {
    for (const run of runs.values()) {
      if (run.status === 'running' && run.provider === providerName) return true
    }
    return false
  }

  const buildChildEnv = (providerName, effectiveModel, executionMode) => {
    const childEnv = {
      ...process.env,
      PDUAV_BRIDGE_MODE: executionMode,
      CI: '1',
    }
    if (
      providerName === 'aider' &&
      typeof effectiveModel === 'string' &&
      /^(ollama_chat|ollama)\//i.test(effectiveModel.trim()) &&
      !childEnv.OLLAMA_API_BASE
    ) {
      childEnv.OLLAMA_API_BASE = DEFAULT_OLLAMA_API_BASE
    }
    return childEnv
  }

  const enrichProbedAgents = (rawAgents) =>
    rawAgents.map((agent) => {
      if (agent.provider !== 'aider') return agent
      if (!agent.binaryFound) {
        return {
          ...agent,
          readinessState: 'not_installed',
          llmVerified: false,
          llmVerifiedAt: null,
        }
      }
      if (agent.authStatus === 'auth_required') {
        return {
          ...agent,
          readinessState: 'auth_required',
          llmVerified: false,
          llmVerifiedAt: null,
        }
      }
      if (agent.authStatus === 'model_unavailable') {
        return {
          ...agent,
          readinessState: 'model_unavailable',
          llmVerified: false,
          llmVerifiedAt: null,
        }
      }
      const isRunning = aiderVerifying || hasActiveRunForProvider('aider')
      const matchesVerifiedModel =
        aiderVerification.verified &&
        (!agent.defaultModel ||
          !aiderVerification.verifiedModel ||
          aiderVerification.verifiedModel === agent.defaultModel)
      const readinessState = isRunning
        ? 'running'
        : matchesVerifiedModel
          ? 'ready'
          : aiderVerification.lastError
            ? 'failed'
            : 'installed'
      return {
        ...agent,
        status: isRunning ? 'running' : agent.status,
        readinessState,
        llmVerified: Boolean(matchesVerifiedModel),
        llmVerifiedAt: matchesVerifiedModel ? aiderVerification.verifiedAt : null,
        note:
          readinessState === 'ready'
            ? `EXTERNAL_CLI · ${agent.version || 'aider'} · READY (${aiderVerification.verifiedModel || agent.defaultModel || 'model'}) · Đã xác minh LLM thật`
            : readinessState === 'failed'
              ? `EXTERNAL_CLI · ${agent.version || 'aider'} · FAILED (${aiderVerification.lastError})`
              : agent.note,
      }
    })

  const broadcastEvent = (run, event) => {
    run.events.push(event)
    const frame = `data: ${JSON.stringify(event)}\n\n`
    for (const res of run.subscribers) {
      try {
        res.write(frame)
      } catch {
        run.subscribers.delete(res)
      }
    }
    if (event.type === 'completed' || event.type === 'failed' || event.type === 'cancelled') {
      for (const res of run.subscribers) {
        try {
          res.end()
        } catch {
          // ignore
        }
      }
      run.subscribers.clear()
    }
  }

  const applyCors = (req, res) => {
    const origin = req.headers.origin
    if (!origin) return true
    if (!isOriginAllowed(origin, allowedOrigins)) {
      sendJson(res, 403, { ok: false, error: `Origin không được phép: ${origin}` })
      return false
    }
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-PDUAV-Bridge-Token, Accept')
    return true
  }

  const server = http.createServer(async (req, res) => {
    if (!applyCors(req, res)) return

    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const providedToken = req.headers['x-pduav-bridge-token']
    if (!safeTokenEquals(Array.isArray(providedToken) ? providedToken[0] : providedToken, token)) {
      sendJson(res, 401, { ok: false, error: 'Thiếu hoặc sai X-PDUAV-Bridge-Token.' })
      return
    }

    const reqUrl = new URL(req.url || '/', `http://${host}`)
    const pathname = reqUrl.pathname

    // GET /health hoặc GET /agents
    if (req.method === 'GET' && (pathname === '/health' || pathname === '/agents')) {
      const agents = enrichProbedAgents(probeFn())
      sendJson(res, 200, {
        ok: true,
        mode: 'read_only',
        workspaceRoot,
        activeProcesses: activeRunCount(),
        maxConcurrent,
        agents,
      })
      return
    }

    // POST /agents/aider/verify — gọi LLM thật tối giản (--chat-mode ask, KHÔNG --dry-run) để xác minh Aider READY
    if (req.method === 'POST' && pathname === '/agents/aider/verify') {
      let body
      try {
        body = await readJsonBody(req)
      } catch (err) {
        sendJson(res, err.statusCode || 400, { ok: false, error: err.message })
        return
      }

      if (body.userInitiated !== true) {
        sendJson(res, 403, {
          ok: false,
          code: 'USER_INITIATION_REQUIRED',
          error: 'Xác minh LLM thật cho Aider phải do người dùng chủ động kích hoạt (userInitiated=true).',
        })
        return
      }

      if (aiderVerifying || hasActiveRunForProvider('aider')) {
        sendJson(res, 429, {
          ok: false,
          code: 'AIDER_BUSY',
          error: 'Aider đang có tiến trình chạy. Vui lòng chờ hoàn tất hoặc hủy trước khi xác minh.',
        })
        return
      }

      const probed = probeFn().find((a) => a.provider === 'aider')
      if (!probed || !probed.binaryFound || !probed.binaryPath) {
        sendJson(res, 503, {
          ok: false,
          code: 'NOT_INSTALLED',
          readinessState: 'not_installed',
          error: 'Không tìm thấy binary Aider CLI trên máy.',
        })
        return
      }
      if (probed.authStatus === 'auth_required') {
        sendJson(res, 503, {
          ok: false,
          code: 'AUTH_REQUIRED',
          readinessState: 'auth_required',
          error: probed.setupHint || 'Aider chưa cấu hình Ollama local hay API credentials.',
        })
        return
      }
      if (probed.authStatus === 'model_unavailable') {
        sendJson(res, 503, {
          ok: false,
          code: 'MODEL_UNAVAILABLE',
          readinessState: 'model_unavailable',
          error: probed.setupHint || 'Chưa có model khả dụng cho Aider CLI.',
        })
        return
      }

      const requestedModel =
        typeof body.model === 'string' && body.model.trim()
          ? body.model.trim()
          : probed.defaultModel
      let cliArgs
      try {
        cliArgs = buildReadOnlyCliArgs(
          'aider',
          'Reply with a single confirmation token: AIDER_LLM_VERIFIED',
          {
            model: requestedModel,
            hasPaidAuth: Boolean(probed.hasPaidAuth),
            hasLocalProvider: Boolean(probed.hasLocalProvider),
            allowPaidModel: body.allowPaidModel === true,
            capability: 'analysis.read_only',
          },
        )
      } catch (err) {
        sendJson(res, err.statusCode || 400, {
          ok: false,
          code: err.code || 'BILLING_GUARD',
          readinessState: 'installed',
          error: err.message,
        })
        return
      }

      const verifyTimeoutMs = Math.min(
        60_000,
        Math.max(1_000, Number(body.timeoutMs) || 35_000),
      )
      aiderVerifying = true
      const startMs = Date.now()
      let stdout = ''
      let stderr = ''
      let timedOut = false

      const child = spawnImpl(probed.binaryPath, cliArgs, {
        cwd: workspaceRoot,
        shell: false,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: buildChildEnv('aider', requestedModel, 'read_only'),
      })

      const verifyTimer = setTimeout(() => {
        timedOut = true
        terminateChildGroup(child)
      }, verifyTimeoutMs)
      verifyTimer.unref()

      child.stdout?.on('data', (chunk) => {
        const text = redactBridgeSecrets(chunk.toString('utf8'))
        if (stdout.length < MAX_BUFFER_CHARS) stdout += text.slice(0, MAX_BUFFER_CHARS - stdout.length)
      })
      child.stderr?.on('data', (chunk) => {
        const text = redactBridgeSecrets(chunk.toString('utf8'))
        if (stderr.length < MAX_BUFFER_CHARS) stderr += text.slice(0, MAX_BUFFER_CHARS - stderr.length)
      })

      const finishVerify = (code, spawnErr) => {
        clearTimeout(verifyTimer)
        aiderVerifying = false
        const durationMs = Date.now() - startMs
        const combined = `${stdout}\n${stderr}`
        const providerErrorMatch =
          /(AuthenticationError|InvalidAPIKey|APIError|APIConnectionError|NotFoundError|RateLimitError|Connection refused|No API key|Unable to connect)/i.exec(
            combined,
          )

        if (spawnErr || timedOut || code !== 0 || !stdout.trim() || providerErrorMatch) {
          const reason = spawnErr
            ? `Lỗi khởi chạy Aider: ${spawnErr.message}`
            : timedOut
              ? `Xác minh LLM Aider vượt quá timeout ${verifyTimeoutMs}ms.`
              : providerErrorMatch
                ? `Lỗi provider/LLM khi xác minh Aider: ${stderr.trim().split('\n')[0] || stdout.trim().split('\n')[0] || providerErrorMatch[0]}`
                : !stdout.trim()
                  ? 'Aider kết thúc nhưng không có phản hồi thực từ LLM.'
                  : stderr.trim().split('\n')[0] || `Aider thoát với mã lỗi ${code}.`
          aiderVerification.verified = false
          aiderVerification.verifiedAt = null
          aiderVerification.verifiedModel = null
          aiderVerification.lastError = redactBridgeSecrets(reason)
          sendJson(res, 502, {
            ok: false,
            code: timedOut ? 'VERIFY_TIMEOUT' : 'LLM_VERIFY_FAILED',
            readinessState: 'failed',
            model: requestedModel,
            exitCode: code,
            durationMs,
            stdout,
            stderr,
            error: aiderVerification.lastError,
          })
          return
        }

        aiderVerification.verified = true
        aiderVerification.verifiedAt = new Date().toISOString()
        aiderVerification.verifiedModel = requestedModel || probed.defaultModel || 'configured-model'
        aiderVerification.lastError = null
        sendJson(res, 200, {
          ok: true,
          readinessState: 'ready',
          model: aiderVerification.verifiedModel,
          verifiedAt: aiderVerification.verifiedAt,
          exitCode: 0,
          durationMs,
          stdout,
          stderr,
        })
      }

      let settled = false
      child.on('error', (err) => {
        if (settled) return
        settled = true
        finishVerify(null, err)
      })
      child.on('close', (code) => {
        if (settled) return
        settled = true
        finishVerify(code, null)
      })
      return
    }

    // POST /tasks — mặc định READ-ONLY; riêng Aider hỗ trợ `write_approved` có phạm vi file sau ApprovalGate
    if (req.method === 'POST' && pathname === '/tasks') {
      let body
      try {
        body = await readJsonBody(req)
      } catch (err) {
        sendJson(res, err.statusCode || 400, { ok: false, error: err.message })
        return
      }

      const provider = typeof body.provider === 'string' ? body.provider : ''
      const requestedWriteApproved = body.mode === 'write_approved'

      if (body.writeRequested === true) {
        sendJson(res, 403, {
          ok: false,
          code: 'READ_ONLY_ENFORCED',
          error: 'Bridge đang khóa ở chế độ READ-ONLY / ANALYSIS. Không cho phép CLI tự ghi file.',
        })
        return
      }

      if (body.mode && body.mode !== 'read_only') {
        const allowScopedAiderEdit =
          provider === 'aider' &&
          requestedWriteApproved &&
          body.approvalVerified === true &&
          typeof body.approvalId === 'string' &&
          body.approvalId.trim().length > 0 &&
          Array.isArray(body.targetPaths) &&
          body.targetPaths.length > 0

        if (!allowScopedAiderEdit) {
          sendJson(res, 403, {
            ok: false,
            code: 'READ_ONLY_ENFORCED',
            error:
              provider === 'aider' && requestedWriteApproved
                ? 'Chế độ chỉnh sửa Aider bắt buộc phải có ApprovalGate đã phê duyệt (approvalVerified=true, approvalId, targetPaths).'
                : 'Bridge đang khóa ở chế độ READ-ONLY / ANALYSIS. Không cho phép CLI tự ghi file.',
          })
          return
        }
      }

      if (body.userInitiated !== true) {
        sendJson(res, 403, {
          ok: false,
          code: 'USER_INITIATION_REQUIRED',
          error: 'Chỉ cho phép chạy CLI khi người dùng chủ động giao nhiệm vụ (userInitiated=true).',
        })
        return
      }

      if (!Object.prototype.hasOwnProperty.call(ALLOWED_PROVIDERS, provider)) {
        sendJson(res, 400, {
          ok: false,
          error: `Provider "${provider}" không nằm trong allowlist (chỉ hỗ trợ agy, gemini, claude, opencode, qwen, aider).`,
        })
        return
      }

      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
      if (!prompt || prompt.length > MAX_PROMPT_CHARS) {
        sendJson(res, 400, {
          ok: false,
          error: `Prompt rỗng hoặc vượt giới hạn ${MAX_PROMPT_CHARS} ký tự.`,
        })
        return
      }

      const taskId =
        typeof body.taskId === 'string' && /^[a-zA-Z0-9._-]{1,64}$/.test(body.taskId)
          ? body.taskId
          : `bridge_${crypto.randomBytes(6).toString('hex')}`

      if (runs.has(taskId)) {
        sendJson(res, 409, { ok: false, error: `Task ID "${taskId}" đã tồn tại.` })
        return
      }

      if (provider === 'aider' && (aiderVerifying || hasActiveRunForProvider('aider'))) {
        sendJson(res, 429, {
          ok: false,
          code: 'AIDER_BUSY',
          error: 'Aider đang thực thi một tiến trình khác; chặn sinh tiến trình trùng lặp trên workspace.',
        })
        return
      }

      if (activeRunCount() >= maxConcurrent) {
        sendJson(res, 429, {
          ok: false,
          error: `Đã đạt giới hạn ${maxConcurrent} tiến trình CLI chạy đồng thời.`,
        })
        return
      }

      let safeCwd
      try {
        safeCwd = resolveSafeWorkspaceDir(workspaceRoot, body.workingSubdir)
      } catch (err) {
        sendJson(res, 403, { ok: false, error: err.message })
        return
      }

      const probed = probeFn().find((a) => a.provider === provider)
      if (!probed || !probed.binaryFound || !probed.binaryPath) {
        sendJson(res, 503, {
          ok: false,
          error: `CLI "${provider}" chưa sẵn sàng trên máy (${probed?.note || 'binary not found'}).`,
        })
        return
      }
      if (probed.authStatus === 'auth_required') {
        sendJson(res, 503, {
          ok: false,
          code: 'AUTH_REQUIRED',
          error: `CLI "${provider}" đã phát hiện nhưng chưa xác thực (${probed.note || 'auth_required'}).`,
        })
        return
      }
      if (probed.authStatus === 'model_unavailable') {
        sendJson(res, 503, {
          ok: false,
          code: 'MODEL_UNAVAILABLE',
          error: `CLI "${provider}" chưa có model khả dụng (${probed.setupHint || probed.note || 'model_unavailable'}).`,
        })
        return
      }

      const requestedTimeout = Number(body.timeoutMs)
      const timeoutMs =
        Number.isFinite(requestedTimeout) && requestedTimeout >= 1_000
          ? Math.min(MAX_TIMEOUT_MS, requestedTimeout)
          : defaultTimeoutMs

      const effectiveModel = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : probed.defaultModel
      const executionMode = requestedWriteApproved ? 'write_approved' : 'read_only'

      let validatedTargetFiles = []
      if (requestedWriteApproved) {
        try {
          validatedTargetFiles = body.targetPaths.map(
            (p) => resolveSafeWorkspaceFile(workspaceRoot, p).normalizedRel,
          )
        } catch (err) {
          sendJson(res, 403, {
            ok: false,
            code: 'INVALID_TARGET_PATH',
            error: err.message,
          })
          return
        }
      }

      let validatedReadOnlyFiles = []
      if (provider === 'aider' && Array.isArray(body.readOnlyFiles) && body.readOnlyFiles.length > 0) {
        try {
          validatedReadOnlyFiles = body.readOnlyFiles.map(
            (p) => resolveSafeWorkspaceFile(workspaceRoot, p).normalizedRel,
          )
        } catch (err) {
          sendJson(res, 403, { ok: false, error: err.message })
          return
        }
      }

      let cliArgs
      try {
        cliArgs = requestedWriteApproved
          ? buildAiderApprovedEditArgs(prompt, validatedTargetFiles, {
              model: effectiveModel,
              hasPaidAuth: Boolean(probed.hasPaidAuth),
              hasLocalProvider: Boolean(probed.hasLocalProvider),
              allowPaidModel: body.allowPaidModel === true,
              approvalId: body.approvalId,
            })
          : buildReadOnlyCliArgs(provider, prompt, {
              model: effectiveModel,
              authType: typeof body.authType === 'string' ? body.authType : undefined,
              hasPaidAuth: Boolean(probed.hasPaidAuth),
              hasLocalProvider: Boolean(probed.hasLocalProvider),
              allowPaidModel: body.allowPaidModel === true,
              capability: typeof body.capability === 'string' ? body.capability : undefined,
              readOnlyFiles: validatedReadOnlyFiles,
            })
      } catch (err) {
        sendJson(res, err.statusCode || 400, {
          ok: false,
          code: err.code || 'INVALID_CLI_ARGS',
          error: err.message,
        })
        return
      }
      const startMs = Date.now()
      const child = spawnImpl(probed.binaryPath, cliArgs, {
        cwd: requestedWriteApproved ? workspaceRoot : safeCwd,
        shell: false,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: buildChildEnv(provider, effectiveModel, executionMode),
      })

      const run = {
        taskId,
        provider,
        model: effectiveModel,
        mode: executionMode,
        status: 'running',
        child,
        stdout: '',
        stderr: '',
        events: [],
        subscribers: new Set(),
        cancelled: false,
        timedOut: false,
        timer: null,
      }
      runs.set(taskId, run)

      broadcastEvent(run, {
        type: 'log',
        timestamp: new Date().toISOString(),
        stream: 'system',
        message: requestedWriteApproved
          ? `[BRIDGE WRITE-APPROVED:${body.approvalId}] Khởi chạy ${provider} (files: ${validatedTargetFiles.join(', ')})`
          : `[BRIDGE READ-ONLY] Khởi chạy ${provider} trong ${path.relative(workspaceRoot, safeCwd) || '.'}`,
      })

      run.timer = setTimeout(() => {
        if (run.status !== 'running') return
        run.timedOut = true
        broadcastEvent(run, {
          type: 'log',
          timestamp: new Date().toISOString(),
          stream: 'stderr',
          message: `Quá thời gian thực thi (${timeoutMs}ms) — đang hủy tiến trình con.`,
        })
        terminateChildGroup(child)
      }, timeoutMs)
      run.timer.unref()

      child.stdout?.on('data', (chunk) => {
        const text = redactBridgeSecrets(chunk.toString('utf8'))
        if (run.stdout.length < MAX_BUFFER_CHARS) {
          run.stdout += text.slice(0, MAX_BUFFER_CHARS - run.stdout.length)
        }
        broadcastEvent(run, {
          type: 'log',
          timestamp: new Date().toISOString(),
          stream: 'stdout',
          message: text,
        })
      })

      child.stderr?.on('data', (chunk) => {
        const text = redactBridgeSecrets(chunk.toString('utf8'))
        if (run.stderr.length < MAX_BUFFER_CHARS) {
          run.stderr += text.slice(0, MAX_BUFFER_CHARS - run.stderr.length)
        }
        broadcastEvent(run, {
          type: 'log',
          timestamp: new Date().toISOString(),
          stream: 'stderr',
          message: text,
        })
      })

      child.on('error', (err) => {
        if (run.timer) clearTimeout(run.timer)
        if (run.status !== 'running') return
        run.status = 'failed'
        broadcastEvent(run, {
          type: 'failed',
          timestamp: new Date().toISOString(),
          exitCode: null,
          stdout: run.stdout,
          stderr: run.stderr,
          durationMs: Date.now() - startMs,
          error: `Lỗi khởi chạy CLI ${provider}: ${err.message}`,
        })
      })

      child.on('close', (code) => {
        if (run.timer) clearTimeout(run.timer)
        if (run.status !== 'running') return
        const durationMs = Date.now() - startMs

        if (run.cancelled) {
          run.status = 'cancelled'
          broadcastEvent(run, {
            type: 'cancelled',
            timestamp: new Date().toISOString(),
            exitCode: code,
            stdout: run.stdout,
            stderr: run.stderr,
            durationMs,
          })
          return
        }

        if (run.timedOut) {
          run.status = 'failed'
          const timeoutMsg = `CLI ${provider} bị dừng do vượt quá timeout ${timeoutMs}ms.`
          if (provider === 'aider') {
            aiderVerification.lastError = timeoutMsg
          }
          broadcastEvent(run, {
            type: 'failed',
            timestamp: new Date().toISOString(),
            exitCode: code,
            stdout: run.stdout,
            stderr: run.stderr,
            durationMs,
            error: timeoutMsg,
          })
          return
        }

        if (code === 0) {
          run.status = 'completed'
          if (provider === 'aider' && run.stdout.trim().length > 0) {
            aiderVerification.verified = true
            aiderVerification.verifiedAt = new Date().toISOString()
            aiderVerification.verifiedModel = run.model || 'configured-model'
            aiderVerification.lastError = null
          }
          broadcastEvent(run, {
            type: 'completed',
            timestamp: new Date().toISOString(),
            exitCode: 0,
            stdout: run.stdout,
            stderr: run.stderr,
            durationMs,
          })
        } else {
          run.status = 'failed'
          const errMsg =
            run.stderr.trim().split('\n')[0] ||
            `CLI ${provider} kết thúc với mã lỗi ${code ?? 'unknown'}.`
          if (provider === 'aider') {
            aiderVerification.lastError = errMsg
          }
          broadcastEvent(run, {
            type: 'failed',
            timestamp: new Date().toISOString(),
            exitCode: code,
            stdout: run.stdout,
            stderr: run.stderr,
            durationMs,
            error: errMsg,
          })
        }
      })

      sendJson(res, 202, {
        ok: true,
        taskId,
        provider,
        mode: executionMode,
        status: 'running',
      })
      return
    }

    // GET /tasks/:id/events — SSE stream thật của tiến trình
    const sseMatch = /^\/tasks\/([^/]+)\/events$/.exec(pathname)
    if (req.method === 'GET' && sseMatch) {
      const taskId = decodeURIComponent(sseMatch[1])
      const run = runs.get(taskId)
      if (!run) {
        sendJson(res, 404, { ok: false, error: `Không tìm thấy task "${taskId}".` })
        return
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      })

      for (const pastEvent of run.events) {
        res.write(`data: ${JSON.stringify(pastEvent)}\n\n`)
      }

      if (run.status !== 'running') {
        res.end()
        return
      }

      run.subscribers.add(res)
      req.on('close', () => {
        run.subscribers.delete(res)
      })
      return
    }

    // POST /tasks/:id/cancel — hủy an toàn tiến trình con
    const cancelMatch = /^\/tasks\/([^/]+)\/cancel$/.exec(pathname)
    if (req.method === 'POST' && cancelMatch) {
      const taskId = decodeURIComponent(cancelMatch[1])
      const run = runs.get(taskId)
      if (!run) {
        sendJson(res, 404, { ok: false, error: `Không tìm thấy task "${taskId}".` })
        return
      }
      if (run.status !== 'running') {
        sendJson(res, 200, { ok: true, taskId, status: run.status })
        return
      }
      run.cancelled = true
      broadcastEvent(run, {
        type: 'log',
        timestamp: new Date().toISOString(),
        stream: 'system',
        message: 'Đã nhận lệnh hủy tác vụ — đang kết thúc tiến trình con an toàn.',
      })
      terminateChildGroup(run.child)
      sendJson(res, 200, { ok: true, taskId, status: 'cancelling' })
      return
    }

    sendJson(res, 404, { ok: false, error: 'Endpoint không tồn tại.' })
  })

  const shutdownAllChildren = () => {
    for (const run of runs.values()) {
      if (run.timer) clearTimeout(run.timer)
      if (run.status === 'running') {
        run.cancelled = true
        terminateChildGroup(run.child)
      }
    }
  }

  server.on('close', shutdownAllChildren)

  return {
    server,
    token,
    host,
    workspaceRoot,
    shutdownAllChildren,
  }
}

// Chạy trực tiếp khi gọi `node scripts/agent-bridge.mjs`
const isDirectEntry =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectEntry) {
  const port = Number(process.env.PDUAV_BRIDGE_PORT || DEFAULT_PORT)
  const workspaceRoot = process.env.PDUAV_WORKSPACE_ROOT || process.cwd()
  const rawOrigins = process.env.PDUAV_BRIDGE_ORIGINS
    ? process.env.PDUAV_BRIDGE_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS

  const allowedOrigins = rawOrigins.filter((origin) => {
    try {
      const u = new URL(origin)
      return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')
    } catch {
      return false
    }
  })

  const bridge = createBridgeServer({
    host: DEFAULT_HOST,
    workspaceRoot,
    token: process.env.PDUAV_BRIDGE_TOKEN || undefined,
    allowedOrigins: allowedOrigins.length > 0 ? allowedOrigins : DEFAULT_ALLOWED_ORIGINS,
  })

  bridge.server.listen(port, DEFAULT_HOST, () => {
    const probed = probeCliProviders()
    console.log(`[PDUAV Agent Bridge] Listening on http://${DEFAULT_HOST}:${port} (MODE: READ-ONLY)`)
    console.log(`[PDUAV Agent Bridge] Workspace root: ${bridge.workspaceRoot}`)
    console.log(`[PDUAV Agent Bridge] Allowed origins: ${allowedOrigins.join(', ')}`)
    console.log(`[PDUAV Agent Bridge] X-PDUAV-Bridge-Token: ${bridge.token}`)
    for (const a of probed) {
      console.log(
        `  - ${a.id} (${a.provider}): ${a.binaryFound ? `FOUND ${a.binaryPath} (${a.version || 'ok'})` : 'UNAVAILABLE'}`,
      )
    }
  })

  const onSignal = () => {
    bridge.shutdownAllChildren()
    bridge.server.close(() => process.exit(0))
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
}
