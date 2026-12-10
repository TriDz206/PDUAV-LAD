import { useState } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  FileDiff,
  GitBranch,
  Play,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react'
import type { AutoCircuitDesignResult } from '../../engine/autoWiringEngine'
import type {
  CreateWorkflowInput,
  WorkflowExecutionScope,
  WorkflowRunSnapshot,
} from '../../engine/aiOffice'
import type { HardwareComponent, PlacedPart, SimulationState, Wire } from '../../types/lab'

interface WorkflowTeamPanelProps {
  workflows: WorkflowRunSnapshot[]
  catalog: HardwareComponent[]
  parts: PlacedPart[]
  wires: Wire[]
  sim: SimulationState
  onLaunchWorkflow: (input: CreateWorkflowInput) => Promise<WorkflowRunSnapshot>
  onApproveGate: (
    workflowId: string,
    stageId: 'approval' | 'integration_approval',
  ) => Promise<WorkflowRunSnapshot>
  onRejectGate: (
    workflowId: string,
    stageId: 'approval' | 'integration_approval',
    actor?: string,
    reason?: string,
  ) => WorkflowRunSnapshot
  onResumeWorkflow: (workflowId: string) => Promise<WorkflowRunSnapshot>
  onCancelWorkflow: (workflowId: string) => Promise<WorkflowRunSnapshot>
  onApplyApprovedCircuit: (parts: PlacedPart[], wires: Wire[], summary: string) => void
  onApplyApprovedCode: (code: string) => void
}

export function WorkflowTeamPanel({
  workflows,
  catalog,
  parts,
  wires,
  sim,
  onLaunchWorkflow,
  onApproveGate,
  onRejectGate,
  onResumeWorkflow,
  onCancelWorkflow,
  onApplyApprovedCircuit,
  onApplyApprovedCode,
}: WorkflowTeamPanelProps) {
  const [request, setRequest] = useState(
    'Thiết kế mạch ESP32 đọc cảm biến BH1750 và hiển thị LCD I2C, kiểm tra ERC và sinh code ESP32',
  )
  const [scope, setScope] = useState<WorkflowExecutionScope>('local_electronics')
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string | null>(null)
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [appliedMsg, setAppliedMsg] = useState<string | null>(null)

  const activeWorkflow =
    workflows.find((w) => w.id === selectedWorkflowId) ?? workflows[0] ?? null

  const activeArtifact = activeWorkflow
    ? activeWorkflow.artifacts.find((a) => a.id === selectedArtifactId) ??
      activeWorkflow.artifacts[activeWorkflow.artifacts.length - 1] ??
      null
    : null

  const handleLaunch = async (event: React.FormEvent) => {
    event.preventDefault()
    setErrorMsg(null)
    setAppliedMsg(null)
    try {
      const result = await onLaunchWorkflow({
        request,
        scope,
        catalog,
        currentParts: parts,
        currentWires: wires,
        sim,
      })
      setSelectedWorkflowId(result.id)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    }
  }

  const integrationCompleted =
    activeWorkflow?.stages.find((s) => s.stageId === 'integration_approval')?.status === 'completed'

  const circuitArtifact = activeWorkflow?.artifacts.find((a) => a.kind === 'circuit_design')
  const firmwareArtifact = activeWorkflow?.artifacts.find((a) => a.kind === 'firmware_code')

  return (
    <div className="aio-panel-scroll">
      <form className="aio-block aio-dispatch-form" onSubmit={(e) => void handleLaunch(e)}>
        <h4>
          <GitBranch size={13} /> AI Project Manager · Quy trình 9 bước
        </h4>
        <label>
          Yêu cầu dự án
          <textarea
            rows={3}
            value={request}
            onChange={(e) => setRequest(e.target.value)}
            placeholder="Nhập mục tiêu mạch điện tử / phần mềm cần đội Agent triển khai..."
          />
        </label>
        <label>
          Phạm vi thực thi
          <select
            value={scope}
            onChange={(e) => setScope(e.target.value as WorkflowExecutionScope)}
          >
            <option value="local_electronics">
              Local Electronics (chạy LOCAL_ENGINE thật, bỏ qua minh bạch CLI khi Bridge offline)
            </option>
            <option value="full_team">
              Full 9-Stage Team (yêu cầu Bridge kết nối agy/claude/gemini cho bước CLI)
            </option>
          </select>
        </label>
        {errorMsg && (
          <div className="aio-error-box">
            <AlertCircle size={13} />
            <span>{errorMsg}</span>
          </div>
        )}
        <button type="submit" className="btn-primary">
          <Play size={13} /> Tạo DAG & Chạy Quy trình
        </button>
      </form>

      {appliedMsg && (
        <div className="aio-ok-box">
          <CheckCircle2 size={13} />
          <span>{appliedMsg}</span>
        </div>
      )}

      {workflows.length > 1 && (
        <div className="aio-block">
          <label style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
            Phiên Workflow
            <select
              value={activeWorkflow?.id ?? ''}
              onChange={(e) => setSelectedWorkflowId(e.target.value)}
              style={{ width: '100%', marginTop: 4 }}
            >
              {workflows.map((wf) => (
                <option key={wf.id} value={wf.id}>
                  {wf.id} · [{wf.status}] · {wf.request.slice(0, 38)}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {activeWorkflow && (
        <>
          <div className="aio-block">
            <div className="aio-task-top">
              <strong className="mono">{activeWorkflow.id}</strong>
              <span className={`aio-task-st st-${activeWorkflow.status}`}>
                {activeWorkflow.status}
              </span>
            </div>
            <p className="aio-muted">{activeWorkflow.collaborationDisclosure}</p>

            {activeWorkflow.unexecutableStages.length > 0 && (
              <div className="aio-warn-box">
                <AlertTriangle size={13} />
                <span>
                  {activeWorkflow.unexecutableStages.length} bước thiếu CLI/Runtime:{' '}
                  {activeWorkflow.unexecutableStages.map((s) => s.stageId).join(', ')}
                </span>
              </div>
            )}

            <div className="aio-task-actions">
              {(activeWorkflow.status === 'blocked' ||
                activeWorkflow.status === 'failed' ||
                activeWorkflow.status === 'cancelled') && (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => void onResumeWorkflow(activeWorkflow.id)}
                >
                  <RefreshCw size={12} /> Resume an toàn
                </button>
              )}
              {activeWorkflow.status !== 'completed' && activeWorkflow.status !== 'cancelled' && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void onCancelWorkflow(activeWorkflow.id)}
                >
                  <XCircle size={12} /> Hủy Workflow
                </button>
              )}
            </div>
          </div>

          {/* 9-Stage DAG */}
          <div className="aio-block">
            <h4>Luồng 9 bước & Dependency DAG</h4>
            <div className="aio-stage-list">
              {activeWorkflow.stages.map((stage) => (
                <div key={stage.stageId} className={`aio-stage-row st-${stage.status}`}>
                  <div className="aio-task-top">
                    <strong>{stage.label}</strong>
                    <span className={`aio-task-st st-${stage.status}`}>{stage.status}</span>
                  </div>
                  <div className="aio-task-meta mono">
                    <span>{stage.runtimeKind}</span>
                    {stage.assignedAgentId && <span>· {stage.assignedAgentId}</span>}
                    {stage.dependsOn.length > 0 && (
                      <span>· deps: {stage.dependsOn.join(',')}</span>
                    )}
                    {stage.attempts > 0 && (
                      <span>
                        · try {stage.attempts}/{stage.maxAttempts}
                      </span>
                    )}
                    {stage.failureKind && <span>· [{stage.failureKind}]</span>}
                  </div>
                  <div className="aio-muted">{stage.error || stage.note}</div>

                  {stage.status === 'awaiting_approval' &&
                    (stage.stageId === 'approval' ||
                      stage.stageId === 'integration_approval') && (
                      <div className="aio-task-actions">
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() =>
                            void onApproveGate(
                              activeWorkflow.id,
                              stage.stageId as 'approval' | 'integration_approval',
                            )
                          }
                        >
                          <ShieldCheck size={12} /> Phê duyệt
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() =>
                            onRejectGate(
                              activeWorkflow.id,
                              stage.stageId as 'approval' | 'integration_approval',
                              'user-operator',
                              `Từ chối ở cổng ${stage.stageId}`,
                            )
                          }
                        >
                          <XCircle size={12} /> Từ chối
                        </button>
                      </div>
                    )}
                </div>
              ))}
            </div>
          </div>

          {/* Integration Apply Action — ONLY unlocked after Stage 9 Human Approval */}
          {integrationCompleted && (circuitArtifact || firmwareArtifact) && (
            <div className="aio-block">
              <h4>
                <FileDiff size={13} /> Tích hợp đã được phê duyệt
              </h4>
              <div className="aio-task-actions">
                {circuitArtifact && (
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => {
                      const design = circuitArtifact.data as AutoCircuitDesignResult | undefined
                      if (!design?.wiring) return
                      onApplyApprovedCircuit(
                        design.wiring.parts,
                        design.wiring.wires,
                        design.plan.summary,
                      )
                      setAppliedMsg(
                        `Đã tích hợp sơ đồ đã duyệt (${design.wiring.parts.length} LK, ${design.wiring.wires.length} dây).`,
                      )
                    }}
                  >
                    <ShieldCheck size={12} /> Áp dụng Sơ đồ 2D/3D
                  </button>
                )}
                {firmwareArtifact && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      const codeData = firmwareArtifact.data as { code?: string } | undefined
                      if (!codeData?.code) return
                      onApplyApprovedCode(codeData.code)
                      setAppliedMsg('Đã tích hợp firmware ESP32 đã duyệt vào Code Editor.')
                    }}
                  >
                    <ShieldCheck size={12} /> Áp dụng Code ESP32
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Task Artifacts & Patch Proposals */}
          <div className="aio-block">
            <h4>
              Artifacts ({activeWorkflow.artifacts.length}) · Patch Proposals (
              {activeWorkflow.patchProposals.length})
            </h4>
            {activeWorkflow.artifacts.length === 0 ? (
              <p className="aio-muted">Chưa có artifact nào được tạo.</p>
            ) : (
              <>
                <div className="aio-mini-list">
                  {activeWorkflow.artifacts.map((art) => (
                    <button
                      key={art.id}
                      type="button"
                      className="aio-mini-task"
                      onClick={() => setSelectedArtifactId(art.id)}
                    >
                      <span className="mono">{art.id}</span>
                      <strong>{art.title}</strong>
                      <span className="mono">{art.source}</span>
                    </button>
                  ))}
                </div>
                {activeArtifact && (
                  <div className="aio-console">
                    <strong>
                      {activeArtifact.id} · {activeArtifact.kind} ({activeArtifact.source})
                    </strong>
                    <pre>{activeArtifact.content}</pre>
                    {activeArtifact.patchProposals.length > 0 && (
                      <div className="aio-muted">
                        Patch:{' '}
                        {activeArtifact.patchProposals
                          .map(
                            (p) =>
                              `${p.targetPath} [${p.approved ? 'APPROVED' : 'PENDING_APPROVAL'}]`,
                          )
                          .join(' · ')}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
}
