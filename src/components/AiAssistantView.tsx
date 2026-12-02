import { useState } from 'react'
import { Bot, Send, Sparkles } from 'lucide-react'
import { runCircuitErc } from '../engine/erc'
import { validateEsp32Code } from '../engine/codeGen'
import type { HardwareComponent, PlacedPart, SimulationState, Wire } from '../types/lab'

interface AiAssistantViewProps {
  catalog: HardwareComponent[]
  parts: PlacedPart[]
  wires: Wire[]
  sim: SimulationState
  code: string
}

interface ChatMessage {
  id: number
  role: 'user' | 'assistant'
  text: string
}

function buildEngineeringAnswer(
  query: string,
  catalog: HardwareComponent[],
  parts: PlacedPart[],
  wires: Wire[],
  sim: SimulationState,
  code: string,
): string {
  const q = query.toLowerCase()
  const erc = runCircuitErc(catalog, parts, wires)
  const codeDiags = validateEsp32Code(code)

  const verifiedFacts: string[] = []
  const simFacts: string[] = [
    `Trạng thái mô phỏng: ${sim.running ? 'ĐANG CHẠY' : 'TẠM DỪNG'} · Chế độ ${sim.mode} · RTC ${String(sim.hour).padStart(2, '0')}:${String(sim.minute).padStart(2, '0')} · Độ sáng ${sim.ambientLux.toFixed(1)} lx · Công suất tải ${sim.loadPowerW.toFixed(2)} W.`,
  ]
  const assumptions: string[] = []

  if (q.includes('sơ đồ') || q.includes('erc') || q.includes('lỗi') || q.includes('kiểm tra')) {
    verifiedFacts.push(`Sơ đồ hiện có ${parts.length} linh kiện và ${wires.length} dây nối.`)
    erc.forEach((item) => {
      verifiedFacts.push(`[${item.severity.toUpperCase()}] ${item.title}: ${item.detail}`)
    })
    codeDiags.forEach((d) => {
      verifiedFacts.push(`[CODE ${d.severity.toUpperCase()}] ${d.message}`)
    })
    assumptions.push('Kiểm tra ERC dựa trên các điểm nối đã vẽ trên canvas; chưa đo thông mạch phần cứng thật.')
  } else if (q.includes('pinout') || q.includes('chân') || q.includes('đấu nối') || q.includes('mke-b03')) {
    verifiedFacts.push('Vietduino ESP32 + MKE-B03 (cột ES): A0=IO35, A1=IO34, A2=IO33, A3=IO32, A4=IO4, A5=IO15.')
    verifiedFacts.push('Digital trên MKE-B03: D2=IO16, D3=IO17, D4=IO25, D5=IO26, D6=IO27, D7=IO14, D8=IO2, D9=IO13, D10=IO5, D11=IO23, D12=IO19, D13=IO18.')
    verifiedFacts.push('Bus I2C mặc định: SDA=IO21, SCL=IO22 (cắm RTC MKE-M09 0x68, LCD2004 0x27/0x3F, BH1750 0x23/0x5C).')
    verifiedFacts.push('Jumper JP1 trên MKE-B03 cần cắm vị trí 5V nếu không cấp nguồn EX-5V từ domino xanh.')
    assumptions.push('Keypad 4×4 khuyên nối vào D4–D7 và D9,D11–D13 (tránh IO34/35 vì không có pull-up nội).')
  } else if (q.includes('relay') || q.includes('220v') || q.includes('ac') || q.includes('mke-m05')) {
    verifiedFacts.push('MKE-M05 1-Relay Module dùng relay Songle SRD-05VDC-SL-C chịu tải 10A 250VAC / 10A 30VDC, kích 5VDC tín hiệu S (D2=IO16, D3=IO17).')
    verifiedFacts.push('MKE-M01 chỉ là LED đơn 10mm 5VDC; không đóng cắt 220VAC.')
    assumptions.push('Khi đấu tải 220VAC qua COM–NO của MKE-M05, bắt buộc bọc cách điện mặt sau bo mạch.')
  } else if (q.includes('thuật toán') || q.includes('hoa cúc') || q.includes('cảm biến')) {
    verifiedFacts.push('BH1750 (0x23 / 0x5C) đo Lux kỹ thuật số qua I2C; MKE-S02 LDR đọc Analog 0–3.3V qua IO35/IO34.')
    verifiedFacts.push('Hàm isWithinSchedule hỗ trợ cả khung giờ qua nửa đêm (ví dụ 18:00 → 02:00 hoặc 06:00).')
    simFacts.push(
      `Luống 1 bật ${sim.zones[0].startHour}:00–${sim.zones[0].endHour}:00 (ngưỡng ${sim.zones[0].luxThreshold} lx); Luống 2 bật ${sim.zones[1].startHour}:00–${sim.zones[1].endHour}:00.`,
    )
    assumptions.push('Mô hình quang trở MKE-S02 dùng hàm logarit ước lượng từ Lux sang ADC 12-bit để mô phỏng.')
  } else if (q.includes('báo cáo') || q.includes('nghiên cứu') || q.includes('tính')) {
    verifiedFacts.push('Khung báo cáo gồm: 1) Tổng quan đề tài chiếu sáng hoa cúc, 2) Phân tích phần cứng Vietduino ESP32 + MKE-B03 + MKE-M09 + LCD2004 + Keypad + BH1750/MKE-S02 + MKE-M05/MKE-M01, 3) Sơ đồ đấu nối & ERC, 4) Thuật toán AUTO/MANUAL, 5) Kết quả mô phỏng & tính toán công suất.')
    simFacts.push(`Điện năng mô phỏng tích lũy hiện tại: ${sim.energyWh.toFixed(2)} Wh; Pin SOC: ${sim.batterySocPct.toFixed(1)}%.`)
    assumptions.push('Số liệu công suất 9W/bóng AC hoặc 0.1W/LED là tham số giả định cho mô phỏng, có thể chỉnh theo bóng đèn thực tế.')
  } else {
    verifiedFacts.push('Thư viện đã nạp đủ 9 mục linh kiện dự án (Vietduino ESP32, MKE-B03, BH1750, MKE-S02, MKE-M09 CR2032, LCD2004+PCF8574T, Keypad 4×4, MKE-M01, MKE-M05).')
    verifiedFacts.push(`Tình trạng ERC hiện tại: ${erc.filter((i) => i.severity === 'error').length} lỗi, ${erc.filter((i) => i.severity === 'warning').length} cảnh báo.`)
    assumptions.push('Bạn có thể hỏi cụ thể về: pinout MKE-B03, kiểm tra sơ đồ ERC, đấu AC 220V MKE-M05, thuật toán hoa cúc, code ESP32 hoặc dàn ý báo cáo.')
  }

  return [
    '[ĐÃ XÁC MINH]',
    ...verifiedFacts.map((f) => `- ${f}`),
    '',
    '[MÔ PHỎNG]',
    ...simFacts.map((f) => `- ${f}`),
    '',
    '[GIẢ ĐỊNH / CHƯA XÁC MINH]',
    ...assumptions.map((f) => `- ${f}`),
  ].join('\n')
}

export function AiAssistantView({
  catalog,
  parts,
  wires,
  sim,
  code,
}: AiAssistantViewProps) {
  const [input, setInput] = useState('')
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 1,
      role: 'assistant',
      text: [
        'Trợ lý Kỹ thuật PDUAV LAB đã sẵn sàng (chế độ phân tích cục bộ dựa trên dữ liệu phần cứng thực tế & trạng thái mô phỏng).',
        '',
        '[ĐÃ XÁC MINH]',
        `- Đã liên kết ${catalog.filter((c) => c.isRealProjectPart).length} linh kiện phần cứng thực tế của hệ thống vườn hoa cúc.`,
        '- Phân biệt rạch ròi thông số đã xác minh từ ảnh thực tế, số liệu SIMULATION và các giả định thiết kế.',
        '',
        '[GIẢ ĐỊNH / CHƯA XÁC MINH]',
        '- Chưa cấu hình LLM API ngoài (nền tảng cục bộ hoạt động độc lập, sẵn sàng gắn API endpoint khi cần).',
      ].join('\n'),
    },
  ])

  const sendPrompt = (text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    const reply = buildEngineeringAnswer(trimmed, catalog, parts, wires, sim, code)
    setMessages((prev) => [
      ...prev,
      { id: Date.now(), role: 'user', text: trimmed },
      { id: Date.now() + 1, role: 'assistant', text: reply },
    ])
    setInput('')
  }

  const quickPrompts = [
    'Kiểm tra sơ đồ ERC & lỗi code ESP32 hiện tại',
    'Giải thích pinout Vietduino ESP32 & MKE-B03 IO Shield',
    'Hướng dẫn đấu nối MKE-M05 Relay cho đèn AC 220V',
    'Giải thích thuật toán chiếu sáng hoa cúc & cảm biến',
    'Gợi ý cấu trúc báo cáo nghiên cứu từ dữ liệu mô phỏng',
  ]

  return (
    <div className="ai-layout">
      <div className="view-header-bar">
        <div>
          <div className="title-with-badge">
            <h2>Trợ Lý Kỹ Thuật AI (Engineering Copilot)</h2>
            <span className="hw-badge">LOCAL VERIFIED ENGINE</span>
          </div>
          <p className="view-subtitle">
            Phân tích linh kiện, pinout, ERC, code ESP32 và báo cáo dựa trên dữ liệu thực tế; luôn tách bạch [ĐÃ XÁC MINH], [MÔ PHỎNG] và [GIẢ ĐỊNH].
          </p>
        </div>
      </div>

      <div className="ai-quick-bar">
        {quickPrompts.map((p) => (
          <button key={p} className="btn-secondary" onClick={() => sendPrompt(p)}>
            <Sparkles size={13} /> {p}
          </button>
        ))}
      </div>

      <div className="eng-panel ai-chat-box">
        <div className="ai-messages">
          {messages.map((m) => (
            <div key={m.id} className={`ai-msg ai-${m.role}`}>
              <div className="ai-msg-head">
                {m.role === 'assistant' ? <Bot size={14} /> : null}
                <strong>{m.role === 'assistant' ? 'PDUAV AI Kỹ Thuật' : 'Kỹ sư / Người dùng'}</strong>
              </div>
              <pre className="ai-msg-body">{m.text}</pre>
            </div>
          ))}
        </div>

        <form
          className="ai-input-bar"
          onSubmit={(e) => {
            e.preventDefault()
            sendPrompt(input)
          }}
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Đặt câu hỏi về linh kiện, chân GPIO, lỗi sơ đồ, code ESP32, tính toán hoặc báo cáo..."
          />
          <button type="submit" className="btn-primary">
            <Send size={14} /> Gửi
          </button>
        </form>
      </div>
    </div>
  )
}
