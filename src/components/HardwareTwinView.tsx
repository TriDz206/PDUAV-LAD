import { useState } from 'react'
import { AlertTriangle, CheckCircle2, ImageOff, Lightbulb } from 'lucide-react'
import type { HardwareComponent, SimulationState } from '../types/lab'
import { getLcd2004Lines, handleKeypadPress } from '../engine/simulation'

interface HardwareTwinViewProps {
  components: HardwareComponent[]
  sim: SimulationState
  onUpdateSim: (updater: (prev: SimulationState) => SimulationState) => void
}

type PhotoViewTab = 'front' | 'back' | 'assembly' | 'render'

export function HardwareTwinView({
  components,
  sim,
  onUpdateSim,
}: HardwareTwinViewProps) {
  const realParts = components.filter((c) => c.isRealProjectPart)
  const [selectedId, setSelectedId] = useState<string>(realParts[0]?.id || 'vietduino-esp32')
  const [photoTab, setPhotoTab] = useState<PhotoViewTab>('front')

  const selected = realParts.find((c) => c.id === selectedId) || realParts[0]
  const lcdLines = getLcd2004Lines(sim)

  const getActivePhoto = (part: HardwareComponent): { url?: string; label: string } => {
    if (photoTab === 'front') return { url: part.images.front, label: 'Ảnh thực tế mặt trước' }
    if (photoTab === 'back') return { url: part.images.back, label: 'Ảnh thực tế mặt sau' }
    if (photoTab === 'assembly') {
      return {
        url: part.images.assembly || part.images.pinout,
        label: part.images.assembly ? 'Ảnh lắp ráp thực tế' : 'Sơ đồ chân tham chiếu',
      }
    }
    return {
      url: part.images.renderBoth || part.images.renderAngle,
      label: 'Ảnh render kỹ thuật',
    }
  }

  const activePhoto = selected ? getActivePhoto(selected) : { label: '' }

  const keypadLayout = [
    ['1', '2', '3', 'A'],
    ['4', '5', '6', 'B'],
    ['7', '8', '9', 'C'],
    ['*', '0', '#', 'D'],
  ]

  const z1On = sim.lamps.some((l) => l.zone === 1 && l.isOn)
  const z2On = sim.lamps.some((l) => l.zone === 2 && l.isOn)

  return (
    <div className="workspace-scroll">
      <div className="view-header-bar">
        <div>
          <div className="title-with-badge">
            <h2>Mô Phỏng Cảm Biến & Linh Kiện Thực Tế</h2>
            <span className="sim-badge">SIMULATION</span>
          </div>
          <p className="view-subtitle">
            Nhấn vào từng linh kiện để xem ảnh thực tế (mặt trước, mặt sau, lắp ráp), pinout và tương tác trực tiếp với LDR/BH1750, RTC, LED, LCD2004 và Keypad 4×4.
          </p>
        </div>
      </div>

      {/* Hardware Strip */}
      <div className="hw-selector-grid">
        {realParts.map((part) => (
          <button
            key={part.id}
            className={`hw-selector-card ${part.id === selected?.id ? 'selected' : ''}`}
            onClick={() => {
              setSelectedId(part.id)
              setPhotoTab('front')
            }}
          >
            <div className="hw-thumb">
              {part.images.front ? (
                <img src={part.images.front} alt={part.name} />
              ) : (
                <div className="no-photo-thumb">
                  <ImageOff size={18} />
                  <span>Chưa có ảnh</span>
                </div>
              )}
            </div>
            <div className="hw-meta">
              <strong>{part.name}</strong>
              <small>{part.model}</small>
            </div>
          </button>
        ))}
      </div>

      <div className="twin-two-col">
        {/* Left: Real Component Inspector */}
        {selected && (
          <div className="eng-panel twin-inspector">
            <div className="row-between">
              <div>
                <h3>{selected.name}</h3>
                <div className="muted-sub">{selected.model} · {selected.manufacturer}</div>
              </div>
              <span className="status-pill ok">
                <CheckCircle2 size={13} /> Đã đối chiếu model
              </span>
            </div>

            <div className="photo-tab-bar">
              <button className={photoTab === 'front' ? 'active' : ''} onClick={() => setPhotoTab('front')}>
                Mặt trước
              </button>
              <button className={photoTab === 'back' ? 'active' : ''} onClick={() => setPhotoTab('back')}>
                Mặt sau
              </button>
              <button className={photoTab === 'assembly' ? 'active' : ''} onClick={() => setPhotoTab('assembly')}>
                Lắp ráp / Sơ đồ
              </button>
              <button className={photoTab === 'render' ? 'active' : ''} onClick={() => setPhotoTab('render')}>
                Render
              </button>
            </div>

            <div className="real-photo-stage">
              {activePhoto.url ? (
                <img src={activePhoto.url} alt={`${selected.name} - ${activePhoto.label}`} />
              ) : (
                <div className="missing-photo-box">
                  <ImageOff size={28} />
                  <strong>Không có ảnh cho góc nhìn này</strong>
                  <p>{selected.datasheetNotes}</p>
                </div>
              )}
            </div>
            <div className="photo-caption">
              <span>{activePhoto.label}</span>
              <span className="muted-sub">{selected.images.sourceDirNote}</span>
            </div>

            {selected.images.missingNotes && selected.images.missingNotes.length > 0 && (
              <div className="warning-banner">
                <AlertTriangle size={14} />
                <span>{selected.images.missingNotes.join(' · ')}</span>
              </div>
            )}

            <div className="spec-kv-list">
              <div><span>Điện áp</span><strong>{selected.voltage}</strong></div>
              <div><span>Dòng điện</span><strong>{selected.current}</strong></div>
              <div><span>Giao tiếp</span><strong>{selected.interfaceType}</strong></div>
            </div>

            <h4>Pinout thực tế</h4>
            <table className="eng-table">
              <thead>
                <tr>
                  <th>Chân</th>
                  <th>Chức năng</th>
                  <th>ESP32 GPIO</th>
                  <th>Mức áp</th>
                </tr>
              </thead>
              <tbody>
                {selected.pinoutTable.map((row) => (
                  <tr key={row.pin}>
                    <td className="mono">{row.pin}</td>
                    <td>{row.functionName}</td>
                    <td className="mono">{row.esp32Gpio || '-'}</td>
                    <td className="mono">{row.voltage}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Right: Interactive Twin Controls (LDR/BH1750, RTC, LED, LCD2004, Keypad 4x4) */}
        <div className="twin-sim-stack">
          {/* LDR / BH1750 Twin */}
          <div className="eng-panel">
            <div className="row-between">
              <h4>1. Cảm biến ánh sáng (BH1750 I2C & MKE-S02 LDR)</h4>
              <span className="sim-badge">SIMULATION</span>
            </div>
            <div className="control-group">
              <div className="row-between">
                <span>Cường độ sáng nhập tay: <strong className="mono">{sim.ambientLux.toFixed(1)} lx</strong></span>
                <label className="inline-check">
                  <input
                    type="checkbox"
                    checked={!sim.autoAmbientFromClock}
                    onChange={(e) =>
                      onUpdateSim((p) => ({ ...p, autoAmbientFromClock: !e.target.checked }))
                    }
                  />
                  Chỉnh tay từ thanh trượt
                </label>
              </div>
              <input
                type="range"
                min={1}
                max={600}
                value={Math.min(600, Math.round(sim.ambientLux))}
                onChange={(e) =>
                  onUpdateSim((p) => ({
                    ...p,
                    autoAmbientFromClock: false,
                    manualAmbientLux: Number(e.target.value),
                  }))
                }
              />
            </div>
            <div className="twin-readout-grid">
              <div>
                <small>BH1750 #1 (0x23) / #2 (0x5C)</small>
                <strong className="mono">{sim.sensor1Lux.toFixed(1)} lx / {sim.sensor2Lux.toFixed(1)} lx</strong>
              </div>
              <div>
                <small>MKE-S02 ADC (IO35 / IO34)</small>
                <strong className="mono">{sim.sensor1Adc} / {sim.sensor2Adc}</strong>
              </div>
              <div>
                <small>Điện áp chân Analog</small>
                <strong className="mono">
                  {((sim.sensor1Adc / 4095) * 3.3).toFixed(2)}V / {((sim.sensor2Adc / 4095) * 3.3).toFixed(2)}V
                </strong>
              </div>
              <div>
                <small>Trạng thái ngưỡng ({sim.zones[0].luxThreshold} lx)</small>
                <strong className={sim.sensor1Lux < sim.zones[0].luxThreshold ? 'status-warn' : 'status-ok'}>
                  {sim.sensor1Lux < sim.zones[0].luxThreshold ? 'TRỜI TỐI (KÍCH HOẠT)' : 'ĐỦ SÁNG'}
                </strong>
              </div>
            </div>
          </div>

          {/* RTC & LED/Relay Twin */}
          <div className="twin-two-sub">
            <div className="eng-panel">
              <h4>2. RTC DS1307 (MKE-M09 · 0x68)</h4>
              <div className="rtc-inputs">
                <label>
                  Giờ
                  <input
                    type="number"
                    min={0}
                    max={23}
                    value={sim.hour}
                    onChange={(e) =>
                      onUpdateSim((p) => ({ ...p, hour: Math.min(23, Math.max(0, Number(e.target.value))) }))
                    }
                  />
                </label>
                <label>
                  Phút
                  <input
                    type="number"
                    min={0}
                    max={59}
                    value={sim.minute}
                    onChange={(e) =>
                      onUpdateSim((p) => ({ ...p, minute: Math.min(59, Math.max(0, Number(e.target.value))) }))
                    }
                  />
                </label>
                <label>
                  Ngày
                  <input
                    type="number"
                    min={1}
                    max={31}
                    value={sim.day}
                    onChange={(e) =>
                      onUpdateSim((p) => ({ ...p, day: Math.min(31, Math.max(1, Number(e.target.value))) }))
                    }
                  />
                </label>
                <label>
                  Tháng
                  <input
                    type="number"
                    min={1}
                    max={12}
                    value={sim.month}
                    onChange={(e) =>
                      onUpdateSim((p) => ({ ...p, month: Math.min(12, Math.max(1, Number(e.target.value))) }))
                    }
                  />
                </label>
              </div>
              <label className="speed-select-row">
                <span>Tăng tốc thời gian:</span>
                <select
                  value={sim.speedMultiplier}
                  onChange={(e) =>
                    onUpdateSim((p) => ({ ...p, speedMultiplier: Number(e.target.value) }))
                  }
                >
                  <option value={1}>1× (Thực tế)</option>
                  <option value={10}>10×</option>
                  <option value={60}>60× (1 phút/s)</option>
                  <option value={300}>300× (5 phút/s)</option>
                  <option value={1200}>1200× (20 phút/s)</option>
                </select>
              </label>
            </div>

            <div className="eng-panel">
              <h4>3. LED MKE-M01 & Relay MKE-M05</h4>
              <div className="led-twin-list">
                <button
                  className={`led-twin-btn ${z1On ? 'lit' : ''}`}
                  onClick={() => onUpdateSim((p) => handleKeypadPress(p, 'B'))}
                >
                  <Lightbulb size={16} />
                  <div>
                    <strong>Kênh 1 · GPIO 16 (D2)</strong>
                    <small>{z1On ? 'HIGH (3.3V) · ĐANG BẬT' : 'LOW (0V) · ĐANG TẮT'}</small>
                  </div>
                </button>
                <button
                  className={`led-twin-btn ${z2On ? 'lit' : ''}`}
                  onClick={() => onUpdateSim((p) => handleKeypadPress(p, 'C'))}
                >
                  <Lightbulb size={16} />
                  <div>
                    <strong>Kênh 2 · GPIO 17 (D3)</strong>
                    <small>{z2On ? 'HIGH (3.3V) · ĐANG BẬT' : 'LOW (0V) · ĐANG TẮT'}</small>
                  </div>
                </button>
              </div>
            </div>
          </div>

          {/* LCD2004 + Keypad 4x4 Interactive Twin */}
          <div className="eng-panel">
            <div className="row-between">
              <h4>4. Màn hình LCD2004 (20×4) & Keypad 4×4 Tương Tác</h4>
              <span className="muted-sub">Nhấn phím thật trên bàn phím bên phải để điều khiển LCD & Đèn</span>
            </div>
            <div className="lcd-keypad-row">
              <div className="lcd2004-bezel">
                <div className="lcd2004-screen" aria-label="Màn hình LCD 20x4">
                  {lcdLines.map((line, i) => (
                    <div key={i} className="lcd-row">
                      {line}
                    </div>
                  ))}
                </div>
                <div className="lcd-footer-meta">
                  <span>I2C Addr: 0x27 (PCF8574T)</span>
                  <span>Trang: {sim.lcdPage + 1}/3</span>
                  <span>Phím vừa nhấn: {sim.lastKeyPressed}</span>
                </div>
              </div>

              <div className="keypad-matrix-box">
                {keypadLayout.map((row, rIdx) => (
                  <div className="keypad-row" key={rIdx}>
                    {row.map((key) => (
                      <button
                        key={key}
                        className={`keypad-key ${['A', 'B', 'C', 'D'].includes(key) ? 'fn-key' : ''}`}
                        onClick={() => onUpdateSim((p) => handleKeypadPress(p, key))}
                      >
                        {key}
                      </button>
                    ))}
                  </div>
                ))}
                <small className="muted-sub">
                  A: AUTO/TAY · B: Đèn 1 · C: Đèn 2 · D: Đổi trang · #: Cài giờ · *: Ngưỡng Lux
                </small>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
