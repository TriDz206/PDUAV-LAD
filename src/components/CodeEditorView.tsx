import { useMemo, useRef, useState } from 'react'
import { AlertCircle, AlertTriangle, CheckCircle2, Cpu, Download, FolderOpen, Save, Wand2 } from 'lucide-react'
import {
  generateChrysanthemumCode,
  generateCodeFromCircuit,
  generatePresetTestSketch,
  validateEsp32Code,
} from '../engine/codeGen'
import type { PlacedPart, SimulationState, Wire } from '../types/lab'

interface CodeEditorViewProps {
  code: string
  setCode: React.Dispatch<React.SetStateAction<string>>
  board: string
  setBoard: (b: string) => void
  sim: SimulationState
  parts: PlacedPart[]
  wires: Wire[]
}

function highlightCppLine(line: string) {
  // Tokenize safely into spans without dangerouslySetInnerHTML
  const commentIdx = line.indexOf('//')
  const codePart = commentIdx >= 0 ? line.slice(0, commentIdx) : line
  const commentPart = commentIdx >= 0 ? line.slice(commentIdx) : ''

  const tokens = codePart.split(
    /(\b(?:include|define|constexpr|const|void|int|float|bool|byte|char|long|unsigned|static|if|else|for|while|return|true|false|HIGH|LOW|INPUT|OUTPUT|INPUT_PULLUP)\b|"[^"]*"|\b\d+(?:\.\d+)?f?\b)/g,
  )

  return (
    <>
      {tokens.map((tok, i) => {
        if (!tok) return null
        if (tok.startsWith('"') && tok.endsWith('"')) {
          return (
            <span key={i} className="tok-str">
              {tok}
            </span>
          )
        }
        if (/^\d+(?:\.\d+)?f?$/.test(tok)) {
          return (
            <span key={i} className="tok-num">
              {tok}
            </span>
          )
        }
        if (
          /^(include|define|constexpr|const|void|int|float|bool|byte|char|long|unsigned|static|if|else|for|while|return)$/.test(
            tok,
          )
        ) {
          return (
            <span key={i} className="tok-kw">
              {tok}
            </span>
          )
        }
        if (/^(true|false|HIGH|LOW|INPUT|OUTPUT|INPUT_PULLUP)$/.test(tok)) {
          return (
            <span key={i} className="tok-const">
              {tok}
            </span>
          )
        }
        return <span key={i}>{tok}</span>
      })}
      {commentPart && <span className="tok-cmt">{commentPart}</span>}
    </>
  )
}

export function CodeEditorView({
  code,
  setCode,
  board,
  setBoard,
  sim,
  parts,
  wires,
}: CodeEditorViewProps) {
  const [savedMsg, setSavedMsg] = useState('')
  const [checkedAt, setCheckedAt] = useState('')
  const preRef = useRef<HTMLPreElement | null>(null)

  const lines = useMemo(() => code.split('\n'), [code])
  const diagnostics = useMemo(() => validateEsp32Code(code), [code])

  const syncScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    if (preRef.current) {
      preRef.current.scrollTop = e.currentTarget.scrollTop
      preRef.current.scrollLeft = e.currentTarget.scrollLeft
    }
  }

  const handleSaveLocal = () => {
    localStorage.setItem('pduav-code', code)
    setSavedMsg(`Đã lưu lúc ${new Date().toLocaleTimeString()}`)
  }

  const handleOpenIno = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => setCode(String(reader.result || ''))
    reader.readAsText(file)
    e.target.value = ''
  }

  const handleExportIno = () => {
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'vuon_hoa_cuc_esp32.ino'
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="code-page-layout">
      <div className="code-toolbar">
        <label>
          Board:
          <select value={board} onChange={(e) => setBoard(e.target.value)}>
            <option>Vietduino ESP32 (ESP-WROOM-32E)</option>
            <option>ESP32 Dev Module</option>
            <option>Arduino Uno</option>
          </select>
        </label>

        <div className="tools">
          <button
            className="btn-primary"
            onClick={() => setCode(generateChrysanthemumCode(sim))}
          >
            <Wand2 size={13} /> Sinh từ Thuật toán
          </button>
          <button
            onClick={() => setCode(generateCodeFromCircuit(parts, wires, sim))}
          >
            <Cpu size={13} /> Sinh từ Sơ đồ ({parts.length} LK)
          </button>
          <select
            defaultValue=""
            onChange={(e) => {
              if (!e.target.value) return
              setCode(generatePresetTestSketch(e.target.value as 'rtc' | 'bh1750' | 'mkes02'))
              e.target.value = ''
            }}
          >
            <option value="" disabled>
              Sinh code mẫu test...
            </option>
            <option value="rtc">Test RTC MKE-M09 (DS1307)</option>
            <option value="bh1750">Test 2× BH1750 (0x23 & 0x5C)</option>
            <option value="mkes02">Test 2× MKE-S02 + 2× MKE-M01</option>
          </select>
          <button onClick={() => setCheckedAt(new Date().toLocaleTimeString())}>
            Kiểm tra lỗi
          </button>
          <button onClick={handleSaveLocal}>
            <Save size={13} /> Lưu
          </button>
          <label className="tool-file-btn">
            <FolderOpen size={13} /> Mở
            <input type="file" accept=".ino,.cpp,.c,.txt" onChange={handleOpenIno} hidden />
          </label>
          <button onClick={handleExportIno}>
            <Download size={13} /> Xuất .ino
          </button>
        </div>
      </div>

      <div className="code-body-split">
        <div className="code-editor-container">
          <div className="line-gutter" aria-hidden="true">
            {lines.map((_, idx) => (
              <div key={idx}>{idx + 1}</div>
            ))}
          </div>
          <div className="code-highlight-wrap">
            <pre ref={preRef} className="code-highlight-layer" aria-hidden="true">
              {lines.map((line, idx) => (
                <div key={idx}>{line ? highlightCppLine(line) : ' '}</div>
              ))}
            </pre>
            <textarea
              className="code-editor-input"
              spellCheck={false}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              onScroll={syncScroll}
            />
          </div>
        </div>

        <aside className="code-diag-panel">
          <div className="row-between">
            <h4>Kiểm tra Code ESP32</h4>
            <span className="muted-sub">{checkedAt || 'Tự động'}</span>
          </div>
          <p className="muted-sub">
            Kiểm tra cú pháp cơ bản và tương thích pinout thực tế Vietduino ESP32 / MKE-B03 (tránh IO34/35 OUTPUT, tránh GPIO 6–11 Flash).
          </p>
          <div className="erc-list">
            {diagnostics.map((d, idx) => (
              <div key={idx} className={`erc-item erc-${d.severity}`}>
                <div className="erc-title">
                  {d.severity === 'error' ? (
                    <AlertCircle size={14} />
                  ) : d.severity === 'warning' ? (
                    <AlertTriangle size={14} />
                  ) : (
                    <CheckCircle2 size={14} />
                  )}
                  <strong>{d.line ? `Dòng ${d.line}` : 'Phân tích tĩnh'}</strong>
                </div>
                <p>{d.message}</p>
              </div>
            ))}
          </div>
          {savedMsg && <div className="save-toast">{savedMsg}</div>}
        </aside>
      </div>

      <div className="code-footer">
        <span>{board} · main.ino · {lines.length} dòng</span>
        <span>I2C: SDA=IO21, SCL=IO22 · ADC1: IO35/IO34 · Out: IO16/IO17</span>
      </div>
    </div>
  )
}
