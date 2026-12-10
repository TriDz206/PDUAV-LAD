import { useMemo, useState } from 'react'
import { AlertCircle, AlertTriangle, CheckCircle2, Cpu, Sparkles, Wand2, X } from 'lucide-react'
import type { HardwareComponent, PlacedPart, Wire } from '../types/lab'
import {
  autoDesignCircuitFromRequest,
  type AutoCircuitDesignResult,
} from '../engine/autoWiringEngine'

interface AutoCircuitModalProps {
  open: boolean
  catalog: HardwareComponent[]
  onClose: () => void
  onApplyCircuit: (parts: PlacedPart[], wires: Wire[], summary: string) => void
}

const BENCHMARK_PROMPTS = [
  'Mạch ESP32 đọc cảm biến ánh sáng BH1750',
  'Mạch ESP32 hiển thị màn hình LCD I2C',
  'Mạch ESP32 điều khiển LED và điện trở hạn dòng',
  'Mạch ESP32 đọc cảm biến nhiệt độ độ ẩm DHT22',
] as const

export function AutoCircuitModal({
  open,
  catalog,
  onClose,
  onApplyCircuit,
}: AutoCircuitModalProps) {
  const [prompt, setPrompt] = useState<string>(BENCHMARK_PROMPTS[0])
  const [submittedPrompt, setSubmittedPrompt] = useState<string>(BENCHMARK_PROMPTS[0])

  const result: AutoCircuitDesignResult | null = useMemo(() => {
    if (!open || !submittedPrompt.trim()) return null
    return autoDesignCircuitFromRequest(submittedPrompt, catalog)
  }, [catalog, open, submittedPrompt])

  if (!open) return null

  const canApply =
    result !== null &&
    result.wiring.parts.length > 0 &&
    result.mapping.conflicts.length === 0

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-dialog large auto-circuit-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="title-with-badge">
            <Sparkles size={16} />
            <h3>AI Thiết Kế & Đấu Dây Mạch Tự Động</h3>
            <span className="hw-badge">PHASE 1 · CATALOG + ERC VERIFIED</span>
          </div>
          <button className="icon-close" onClick={onClose} aria-label="Đóng">
            <X size={17} />
          </button>
        </div>

        <div className="modal-body auto-circuit-body">
          <form
            className="auto-circuit-form"
            onSubmit={(e) => {
              e.preventDefault()
              setSubmittedPrompt(prompt)
            }}
          >
            <input
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Nhập yêu cầu tiếng Việt (vd: Mạch ESP32 + BH1750 + LCD I2C)..."
              aria-label="Yêu cầu thiết kế mạch điện"
            />
            <button type="submit" className="btn-primary">
              <Wand2 size={14} /> Phân tích mạch
            </button>
          </form>

          <div className="auto-preset-row">
            {BENCHMARK_PROMPTS.map((item) => (
              <button
                key={item}
                type="button"
                className={`btn-secondary ${submittedPrompt === item ? 'active-chip' : ''}`}
                onClick={() => {
                  setPrompt(item)
                  setSubmittedPrompt(item)
                }}
              >
                {item}
              </button>
            ))}
          </div>

          {result && (
            <div className="auto-result-grid">
              {/* Left: Plan + Components + Unresolved/Warnings */}
              <div className="auto-result-col">
                <div className="auto-section">
                  <h4>1. Kế hoạch linh kiện ({result.plan.components.length})</h4>
                  <p className="muted-sub">{result.plan.summary}</p>
                  <ul className="auto-list">
                    {result.plan.components.map((c) => (
                      <li key={c.refId}>
                        <Cpu size={12} />
                        <strong>{c.name}</strong>
                        <span className="mono">{c.catalogType}</span>
                        <small>{c.supplyVoltage} · {c.interfaceKind}</small>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="auto-section">
                  <h4>2. Kiểm tra Bus & ERC</h4>
                  <div className="auto-bus-row mono">
                    <span>I2C: {result.mapping.busReport.i2c.available ? `${result.mapping.busReport.i2c.sdaPin}/${result.mapping.busReport.i2c.sclPin}` : 'N/A'}</span>
                    <span>SPI: {result.mapping.busReport.spi.available ? 'IO18/19/23' : 'N/A'}</span>
                    <span>UART2: {result.mapping.busReport.uart.available ? 'IO16/17' : 'N/A'}</span>
                  </div>
                  <div className={`auto-erc-badge ${result.wiring.ercSummary.passed ? 'ok' : 'err'}`}>
                    {result.wiring.ercSummary.passed ? (
                      <CheckCircle2 size={14} />
                    ) : (
                      <AlertCircle size={14} />
                    )}
                    <span>
                      ERC: {result.wiring.ercSummary.errors} lỗi · {result.wiring.ercSummary.warnings} cảnh báo · {result.wiring.wires.length} dây · {result.wiring.nets.length} net
                    </span>
                  </div>

                  {result.plan.unresolvedItems.map((item) => (
                    <div key={item} className="auto-alert warn">
                      <AlertTriangle size={13} />
                      <span>{item}</span>
                    </div>
                  ))}
                  {result.plan.warnings.map((w) => (
                    <div key={w} className="auto-alert warn">
                      <AlertTriangle size={13} />
                      <span>{w}</span>
                    </div>
                  ))}
                  {result.mapping.conflicts.map((c, idx) => (
                    <div key={`${c.code}-${idx}`} className="auto-alert err">
                      <AlertCircle size={13} />
                      <span>[{c.code}] {c.message}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Right: Pin Mapping Table */}
              <div className="auto-result-col">
                <div className="auto-section">
                  <h4>3. Bảng Pin Mapping & Kết nối điện ({result.mapping.assignments.length})</h4>
                  <div className="auto-table-scroll">
                    <table className="eng-table">
                      <thead>
                        <tr>
                          <th>Net</th>
                          <th>Nguồn</th>
                          <th>Đích</th>
                          <th>Áp</th>
                        </tr>
                      </thead>
                      <tbody>
                        {result.mapping.assignments.map((a) => (
                          <tr key={a.id}>
                            <td className="mono">
                              <span
                                className="cb3d-pin-dot"
                                style={{
                                  display: 'inline-block',
                                  background: a.color,
                                  marginRight: 6,
                                }}
                              />
                              {a.netName}
                            </td>
                            <td className="mono">
                              {a.fromComponentName}.{a.fromPinLabel}
                            </td>
                            <td className="mono">
                              {a.toComponentName}.{a.toPinLabel}
                            </td>
                            <td className="mono">{a.voltage}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Hủy
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={!canApply}
            onClick={() => {
              if (!result) return
              onApplyCircuit(result.wiring.parts, result.wiring.wires, result.plan.summary)
              onClose()
            }}
          >
            <Wand2 size={14} /> Áp dụng vào sơ đồ 2D & 3D
          </button>
        </div>
      </div>
    </div>
  )
}
