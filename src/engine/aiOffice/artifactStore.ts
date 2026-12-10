import { validateWorkspaceRelativePath } from './approvalGate'
import type { OfficeRoleId } from './officeRoles'

/* ==========================================================================
   Phase 3 · Task Artifact Store, Secret Redactor & Patch Proposal Guard
   --------------------------------------------------------------------------
   - Lưu trữ artifact thực tế do từng giai đoạn workflow tạo ra để bàn giao
     (artifact handoff) cho các Agent phía sau.
   - Tự động che (redact) secrets, API keys, Bearer tokens và Bridge token
     trước khi lưu trữ hoặc chuyển ngữ cảnh sang Agent khác.
   - Mọi thay đổi file đều chỉ tồn tại dưới dạng `PatchProposal` artifact
     được kiểm tra biên workspace (`validateWorkspaceRelativePath`) — không
     tự ghi đè file khi chưa có xác nhận người dùng.
   ========================================================================== */

export type TaskArtifactKind =
  | 'requirement_spec'
  | 'architecture_doc'
  | 'task_dag'
  | 'circuit_design'
  | 'firmware_code'
  | 'patch_proposal'
  | 'test_report'
  | 'review_report'
  | 'integration_decision'

export interface PatchProposal {
  id: string
  targetPath: string
  action: 'create' | 'modify' | 'delete'
  summary: string
  /** Nội dung diff hoặc nội dung đề xuất đã che secret; chỉ áp dụng sau khi người dùng duyệt. */
  preview: string
  approved: boolean
  approvedBy?: string
  approvedAt?: string
}

export interface TaskArtifact {
  id: string
  workflowId: string
  stageId: string
  taskId?: string
  producedByRoleId: OfficeRoleId | 'project_manager' | 'human_operator'
  producedByAgentId: string | null
  source: 'LOCAL_ENGINE' | 'EXTERNAL_CLI' | 'PROJECT_MANAGER' | 'HUMAN_APPROVAL'
  kind: TaskArtifactKind
  title: string
  summary: string
  content: string
  data?: unknown
  patchProposals: PatchProposal[]
  createdAt: string
}

const SECRET_PATTERNS: Array<{ regex: RegExp; replacement: string }> = [
  { regex: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: '[REDACTED_API_KEY]' },
  { regex: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacement: '[REDACTED_GOOGLE_KEY]' },
  { regex: /\bghp_[0-9A-Za-z]{20,}\b/g, replacement: '[REDACTED_GITHUB_TOKEN]' },
  { regex: /\bAKIA[0-9A-Z]{16}\b/g, replacement: '[REDACTED_AWS_KEY]' },
  { regex: /(Bearer\s+)[A-Za-z0-9._-]{12,}/gi, replacement: '$1[REDACTED_TOKEN]' },
  {
    regex: /((?:X-PDUAV-Bridge-Token|PDUAV_BRIDGE_TOKEN|API_KEY|SECRET|TOKEN)\s*[:=]\s*['"]?)([^\s'",;]{8,})/gi,
    replacement: '$1[REDACTED_SECRET]',
  },
]

const FORBIDDEN_PATCH_PATTERNS: Array<{ regex: RegExp; reason: string }> = [
  { regex: /\brm\s+-rf\b/i, reason: 'Chứa lệnh xóa nguy hiểm (rm -rf).' },
  { regex: /\bcurl\b[^|\n]*\|\s*(?:sh|bash)\b/i, reason: 'Chứa lệnh tải và chạy shell tùy ý.' },
]

/** Che toàn bộ secrets / API keys / tokens khỏi văn bản log và artifact. */
export function redactSecrets(input: string): string {
  if (!input) return ''
  let sanitized = input
  for (const { regex, replacement } of SECRET_PATTERNS) {
    sanitized = sanitized.replace(regex, replacement)
  }
  return sanitized
}

/**
 * Kiểm tra an toàn một đề xuất patch trước khi lưu vào ArtifactStore:
 * - Đường dẫn phải nằm gọn trong workspace (không `..`, không đường dẫn tuyệt đối, không `.git`/`.env*`).
 * - Chặn nội dung chứa lệnh shell phá hoại.
 */
export function validatePatchProposal(proposal: Omit<PatchProposal, 'id' | 'approved'>): {
  valid: boolean
  normalizedPath?: string
  reason?: string
} {
  const pathCheck = validateWorkspaceRelativePath(proposal.targetPath)
  if (!pathCheck.valid || !pathCheck.normalized) {
    return { valid: false, reason: pathCheck.reason ?? 'Đường dẫn patch không hợp lệ.' }
  }
  for (const rule of FORBIDDEN_PATCH_PATTERNS) {
    if (rule.regex.test(proposal.preview)) {
      return { valid: false, reason: `Patch bị chặn vì lý do an toàn: ${rule.reason}` }
    }
  }
  return { valid: true, normalizedPath: pathCheck.normalized }
}

function cloneArtifact(artifact: TaskArtifact): TaskArtifact {
  return {
    ...artifact,
    patchProposals: artifact.patchProposals.map((p) => ({ ...p })),
  }
}

export class ArtifactStore {
  private readonly artifacts = new Map<string, TaskArtifact>()
  private seq = 0
  private patchSeq = 0

  publish(input: {
    workflowId: string
    stageId: string
    taskId?: string
    producedByRoleId: TaskArtifact['producedByRoleId']
    producedByAgentId: string | null
    source: TaskArtifact['source']
    kind: TaskArtifactKind
    title: string
    summary: string
    content: string
    data?: unknown
    patchProposals?: Array<Omit<PatchProposal, 'id' | 'approved'>>
  }): TaskArtifact {
    const validatedPatches: PatchProposal[] = []
    for (const rawPatch of input.patchProposals ?? []) {
      const check = validatePatchProposal(rawPatch)
      if (!check.valid || !check.normalizedPath) {
        throw new Error(check.reason ?? `Patch không hợp lệ cho "${rawPatch.targetPath}".`)
      }
      this.patchSeq += 1
      validatedPatches.push({
        id: `patch_${this.patchSeq}`,
        targetPath: check.normalizedPath,
        action: rawPatch.action,
        summary: redactSecrets(rawPatch.summary),
        preview: redactSecrets(rawPatch.preview),
        approved: false,
      })
    }

    this.seq += 1
    const artifact: TaskArtifact = {
      id: `art_${this.seq}`,
      workflowId: input.workflowId,
      stageId: input.stageId,
      taskId: input.taskId,
      producedByRoleId: input.producedByRoleId,
      producedByAgentId: input.producedByAgentId,
      source: input.source,
      kind: input.kind,
      title: redactSecrets(input.title),
      summary: redactSecrets(input.summary),
      content: redactSecrets(input.content),
      data: input.data,
      patchProposals: validatedPatches,
      createdAt: new Date().toISOString(),
    }

    this.artifacts.set(artifact.id, artifact)
    return cloneArtifact(artifact)
  }

  get(artifactId: string): TaskArtifact | undefined {
    const found = this.artifacts.get(artifactId)
    return found ? cloneArtifact(found) : undefined
  }

  listByWorkflow(workflowId: string): TaskArtifact[] {
    return Array.from(this.artifacts.values())
      .filter((a) => a.workflowId === workflowId)
      .map(cloneArtifact)
  }

  getLatestForStage(workflowId: string, stageId: string): TaskArtifact | undefined {
    const matching = Array.from(this.artifacts.values()).filter(
      (a) => a.workflowId === workflowId && a.stageId === stageId,
    )
    const latest = matching[matching.length - 1]
    return latest ? cloneArtifact(latest) : undefined
  }

  approvePatchesForWorkflow(workflowId: string, approvedBy: string): PatchProposal[] {
    const updated: PatchProposal[] = []
    const now = new Date().toISOString()
    for (const artifact of this.artifacts.values()) {
      if (artifact.workflowId !== workflowId) continue
      for (const patch of artifact.patchProposals) {
        if (!patch.approved) {
          patch.approved = true
          patch.approvedBy = approvedBy
          patch.approvedAt = now
          updated.push({ ...patch })
        }
      }
    }
    return updated
  }

  /**
   * Tổng hợp ngữ cảnh bàn giao (handoff) thực tế từ các stage phía trước,
   * đã che toàn bộ secret trước khi đưa vào prompt/payload của Agent kế tiếp.
   */
  buildHandoffSummary(workflowId: string, upstreamStageIds: string[], maxChars = 3500): string {
    const parts: string[] = []
    for (const stageId of upstreamStageIds) {
      const latest = this.getLatestForStage(workflowId, stageId)
      if (!latest) continue
      parts.push(
        `--- ARTIFACT [${latest.id}] stage=${latest.stageId} source=${latest.source} ---\n` +
          `${latest.title}: ${latest.summary}\n` +
          `${latest.content.slice(0, 900)}`,
      )
    }
    const combined = redactSecrets(parts.join('\n\n'))
    return combined.length > maxChars ? `${combined.slice(0, maxChars)}\n...[truncated]` : combined
  }
}
