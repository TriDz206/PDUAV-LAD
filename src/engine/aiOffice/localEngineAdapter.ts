import { autoDesignCircuitFromRequest } from '../autoWiringEngine'
import { planCircuitFromRequest } from '../circuitPlanner'
import { generateCodeFromCircuit, validateEsp32Code } from '../codeGen'
import { runCircuitErc } from '../erc'
import { LOCAL_ENGINE_ADAPTER_ID } from './agentRegistry'
import type {
  AgentRuntimeAdapter,
  LocalCircuitDesignPayload,
  LocalCodegenPayload,
  LocalErcPayload,
  RuntimeExecutionContext,
  RuntimeHealth,
  TaskOutput,
} from './types'

/* ==========================================================================
   Phase 1A · Local Engineering Runtime Adapter
   --------------------------------------------------------------------------
   Thực thi các tác vụ kỹ thuật điện tử có thật bằng chính các engine đã kiểm
   thử của PDUAV-LAB (CircuitPlanner, AutoWiringEngine, ERC, CodeGen).
   - Luôn chạy ở chế độ `read_only` (trả về dữ liệu/đề xuất, không tự ghi đĩa).
   - Luôn gắn nhãn `source: 'LOCAL_ENGINE'` — không bao giờ giả danh LLM Agent.
   ========================================================================== */

export class LocalEngineeringAdapter implements AgentRuntimeAdapter {
  readonly id = LOCAL_ENGINE_ADAPTER_ID
  readonly kind = 'local_engine' as const
  readonly mode = 'read_only' as const

  private readonly cancelledTasks = new Set<string>()

  async checkHealth(): Promise<RuntimeHealth> {
    return {
      adapterId: this.id,
      kind: this.kind,
      healthy: true,
      reachable: true,
      mode: this.mode,
      checkedAt: new Date().toISOString(),
      agents: [],
    }
  }

  async cancel(taskId: string): Promise<boolean> {
    this.cancelledTasks.add(taskId)
    return true
  }

  async execute(ctx: RuntimeExecutionContext): Promise<TaskOutput> {
    const startMs = Date.now()
    const { task, signal, onLog } = ctx

    const ensureNotAborted = () => {
      if (signal.aborted || this.cancelledTasks.has(task.id)) {
        this.cancelledTasks.delete(task.id)
        throw new Error('TASK_CANCELLED')
      }
    }

    ensureNotAborted()

    onLog({
      timestamp: new Date().toISOString(),
      stream: 'system',
      message: `[LOCAL_ENGINE] Bắt đầu thực thi capability "${task.capability}" trên ${ctx.agent.id}`,
    })

    if (task.capability === 'circuit.plan') {
      const payload = task.payload as LocalCircuitDesignPayload
      if (!payload || typeof payload.request !== 'string' || !Array.isArray(payload.catalog)) {
        throw new Error('Thiếu payload { request, catalog } hợp lệ cho circuit.plan')
      }
      const plan = planCircuitFromRequest(payload.request, payload.catalog)
      ensureNotAborted()
      const durationMs = Date.now() - startMs
      onLog({
        timestamp: new Date().toISOString(),
        stream: 'stdout',
        message: `${plan.summary} (${plan.components.length} linh kiện, ${plan.signals.length} tín hiệu)`,
      })
      return {
        source: 'LOCAL_ENGINE',
        summary: plan.summary,
        data: plan,
        readOnlyEnforced: true,
        durationMs,
      }
    }

    if (task.capability === 'circuit.autowire') {
      const payload = task.payload as LocalCircuitDesignPayload
      if (!payload || typeof payload.request !== 'string' || !Array.isArray(payload.catalog)) {
        throw new Error('Thiếu payload { request, catalog } hợp lệ cho circuit.autowire')
      }
      const design = autoDesignCircuitFromRequest(payload.request, payload.catalog)
      ensureNotAborted()
      const durationMs = Date.now() - startMs
      const summary = `${design.plan.summary} Đã tạo ${design.wiring.wires.length} dây · ERC: ${design.wiring.ercSummary.errors} lỗi, ${design.wiring.ercSummary.warnings} cảnh báo.`
      onLog({
        timestamp: new Date().toISOString(),
        stream: 'stdout',
        message: summary,
      })
      return {
        source: 'LOCAL_ENGINE',
        summary,
        data: design,
        readOnlyEnforced: true,
        durationMs,
      }
    }

    if (task.capability === 'circuit.erc') {
      const payload = task.payload as LocalErcPayload
      if (
        !payload ||
        !Array.isArray(payload.catalog) ||
        !Array.isArray(payload.parts) ||
        !Array.isArray(payload.wires)
      ) {
        throw new Error('Thiếu payload { catalog, parts, wires } hợp lệ cho circuit.erc')
      }
      const issues = runCircuitErc(payload.catalog, payload.parts, payload.wires)
      ensureNotAborted()
      const errors = issues.filter((i) => i.severity === 'error').length
      const warnings = issues.filter((i) => i.severity === 'warning').length
      const durationMs = Date.now() - startMs
      const summary = `ERC hoàn tất: ${errors} lỗi, ${warnings} cảnh báo (${issues.length} mục).`
      onLog({
        timestamp: new Date().toISOString(),
        stream: 'stdout',
        message: summary,
      })
      return {
        source: 'LOCAL_ENGINE',
        summary,
        data: { issues, errors, warnings },
        readOnlyEnforced: true,
        durationMs,
      }
    }

    if (task.capability === 'firmware.codegen') {
      const payload = task.payload as LocalCodegenPayload
      if (!payload || !Array.isArray(payload.parts) || !Array.isArray(payload.wires) || !payload.sim) {
        throw new Error('Thiếu payload { parts, wires, sim } hợp lệ cho firmware.codegen')
      }
      const code = generateCodeFromCircuit(payload.parts, payload.wires, payload.sim)
      const diagnostics = validateEsp32Code(code)
      ensureNotAborted()
      const durationMs = Date.now() - startMs
      const errorCount = diagnostics.filter((d) => d.severity === 'error').length
      const summary = `Sinh code ESP32 (${code.split('\n').length} dòng) · ${errorCount} lỗi tĩnh.`
      onLog({
        timestamp: new Date().toISOString(),
        stream: 'stdout',
        message: summary,
      })
      return {
        source: 'LOCAL_ENGINE',
        summary,
        data: { code, diagnostics },
        readOnlyEnforced: true,
        durationMs,
      }
    }

    if (task.capability === 'firmware.validate') {
      const payload = task.payload as LocalCodegenPayload
      if (!payload || typeof payload.code !== 'string') {
        throw new Error('Thiếu payload { code } hợp lệ cho firmware.validate')
      }
      const diagnostics = validateEsp32Code(payload.code)
      ensureNotAborted()
      const durationMs = Date.now() - startMs
      const errorCount = diagnostics.filter((d) => d.severity === 'error').length
      const summary = `Kiểm tra tĩnh ESP32: ${errorCount} lỗi, ${diagnostics.length} ghi nhận.`
      onLog({
        timestamp: new Date().toISOString(),
        stream: 'stdout',
        message: summary,
      })
      return {
        source: 'LOCAL_ENGINE',
        summary,
        data: { diagnostics, errorCount },
        readOnlyEnforced: true,
        durationMs,
      }
    }

    throw new Error(`LocalEngineeringAdapter không hỗ trợ capability "${task.capability}".`)
  }
}
