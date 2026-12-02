import { Cloud, CloudRain, Lightbulb, Pause, Play, Sun } from 'lucide-react'
import type { ControlMode, HardwareProfile, ScheduleZone, SimulationState, WeatherType } from '../types/lab'

interface GardenSimulationViewProps {
  sim: SimulationState
  onUpdateSim: (updater: (prev: SimulationState) => SimulationState) => void
  onToggleRun: () => void
  onSetMode: (mode: ControlMode) => void
  onChangeLampCount: (count: number) => void
  onChangeProfile: (profile: HardwareProfile) => void
}

export function GardenSimulationView({
  sim,
  onUpdateSim,
  onToggleRun,
  onSetMode,
  onChangeLampCount,
  onChangeProfile,
}: GardenSimulationViewProps) {
  const h = sim.hour + sim.minute / 60
  const isNight = h < 5.5 || h >= 18.5
  const isTwilight = (h >= 5.5 && h < 6.8) || (h >= 17.2 && h < 18.5)

  const skyTop = isNight
    ? '#0a111d'
    : isTwilight
      ? '#2b3654'
      : sim.weather === 'rainy'
        ? '#3b4a5e'
        : sim.weather === 'cloudy'
          ? '#526f8f'
          : '#2563a8'

  const skyBottom = isNight
    ? '#142033'
    : isTwilight
      ? '#7c534c'
      : sim.weather === 'rainy'
        ? '#5b6c80'
        : sim.weather === 'cloudy'
          ? '#8ca3ba'
          : '#7cb7e8'

  const groundOverlayOpacity = isNight ? 0.62 : isTwilight ? 0.35 : sim.weather === 'rainy' ? 0.28 : 0.04

  const updateZone = (zoneIdx: 0 | 1, patch: Partial<ScheduleZone>) => {
    onUpdateSim((prev) => {
      const zones: [ScheduleZone, ScheduleZone] = [{ ...prev.zones[0] }, { ...prev.zones[1] }]
      zones[zoneIdx] = { ...zones[zoneIdx], ...patch }
      return { ...prev, zones }
    })
  }

  const toggleSingleLamp = (lampId: number) => {
    onUpdateSim((prev) => ({
      ...prev,
      mode: 'MANUAL',
      lamps: prev.lamps.map((l) => (l.id === lampId ? { ...l, manualOn: !l.manualOn } : l)),
    }))
  }

  const zone1Lamps = sim.lamps.filter((l) => l.zone === 1)
  const zone2Lamps = sim.lamps.filter((l) => l.zone === 2)

  return (
    <div className="workspace-scroll">
      <div className="view-header-bar">
        <div>
          <div className="title-with-badge">
            <h2>Mô Phỏng Hệ Thống Chiếu Sáng Vườn Hoa Cúc</h2>
            <span className="sim-badge">SIMULATION</span>
          </div>
          <p className="view-subtitle">
            Thay đổi thời gian, thời tiết, độ sáng hoặc lịch chiếu để quan sát phản ứng của cảm biến, Relay/LED và các luống hoa cúc.
          </p>
        </div>

        <div className="control-cluster">
          <button className={sim.running ? 'btn-warn' : 'btn-primary'} onClick={onToggleRun}>
            {sim.running ? <Pause size={14} /> : <Play size={14} />}
            {sim.running ? 'Tạm dừng' : 'Chạy mô phỏng'}
          </button>
          <div className="segmented-control">
            <button className={sim.mode === 'AUTO' ? 'active' : ''} onClick={() => onSetMode('AUTO')}>
              AUTO
            </button>
            <button className={sim.mode === 'MANUAL' ? 'active' : ''} onClick={() => onSetMode('MANUAL')}>
              MANUAL
            </button>
          </div>
        </div>
      </div>

      <div className="garden-layout">
        <div className="eng-panel garden-stage-panel">
          <div className="stage-hud">
            <span className="mono">
              RTC: {String(sim.hour).padStart(2, '0')}:{String(sim.minute).padStart(2, '0')}:{String(sim.second).padStart(2, '0')}
            </span>
            <span>
              {isNight ? 'Ban đêm' : isTwilight ? 'Chạng vạng' : 'Ban ngày'} ·{' '}
              {sim.weather === 'sunny' ? 'Trời nắng' : sim.weather === 'cloudy' ? 'Nhiều mây' : 'Trời mưa'}
            </span>
            <span className="mono">Ánh sáng: {sim.ambientLux.toFixed(1)} lx</span>
            <span className="mono">Công suất: {sim.loadPowerW.toFixed(1)} W</span>
          </div>

          <svg viewBox="0 0 920 460" className="garden-svg" role="img" aria-label="Mô phỏng vườn hoa cúc">
            <defs>
              <linearGradient id="skyGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={skyTop} />
                <stop offset="100%" stopColor={skyBottom} />
              </linearGradient>
              <linearGradient id="lampCone" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#fde047" stopOpacity="0.48" />
                <stop offset="100%" stopColor="#facc15" stopOpacity="0.03" />
              </linearGradient>
            </defs>

            {/* Sky */}
            <rect x="0" y="0" width="920" height="235" fill="url(#skyGrad)" />

            {/* Sun or Moon */}
            {!isNight ? (
              <circle
                cx={120 + ((Math.max(5.5, Math.min(18.5, h)) - 5.5) / 13) * 680}
                cy={155 - Math.sin(((Math.max(5.5, Math.min(18.5, h)) - 5.5) / 13) * Math.PI) * 110}
                r={sim.weather === 'sunny' ? 24 : 18}
                fill={sim.weather === 'sunny' ? '#fbbf24' : '#cbd5e1'}
                opacity={sim.weather === 'rainy' ? 0.35 : 0.9}
              />
            ) : (
              <circle cx="780" cy="56" r="16" fill="#e2e8f0" opacity="0.85" />
            )}

            {/* Clouds */}
            {(sim.weather === 'cloudy' || sim.weather === 'rainy') && (
              <g fill={sim.weather === 'rainy' ? '#475569' : '#94a3b8'} opacity="0.8">
                <ellipse cx="230" cy="64" rx="58" ry="20" />
                <ellipse cx="265" cy="54" rx="42" ry="22" />
                <ellipse cx="560" cy="76" rx="68" ry="22" />
                <ellipse cx="600" cy="64" rx="44" ry="20" />
              </g>
            )}

            {/* Rain streaks */}
            {sim.weather === 'rainy' && (
              <g stroke="#93c5fd" strokeWidth="1.2" opacity="0.45">
                {Array.from({ length: 34 }, (_, i) => {
                  const rx = 25 + ((i * 29) % 880)
                  const ry = 70 + ((i * 53) % 150)
                  return <line key={i} x1={rx} y1={ry} x2={rx - 10} y2={ry + 24} />
                })}
              </g>
            )}

            {/* Soil / Field Background */}
            <rect x="0" y="235" width="920" height="225" fill="#1f3322" />
            <rect x="0" y="235" width="920" height="225" fill="#060b12" opacity={groundOverlayOpacity} />

            {/* Two Chrysanthemum Beds (Luống 1 & Luống 2) */}
            {[
              { zone: 1 as const, y: 278, lamps: zone1Lamps, label: 'LUỐNG HOA CÚC 1 (Kênh IO16)' },
              { zone: 2 as const, y: 368, lamps: zone2Lamps, label: 'LUỐNG HOA CÚC 2 (Kênh IO17)' },
            ].map((bed) => (
              <g key={bed.zone}>
                <rect x="48" y={bed.y} width="824" height="58" rx="6" fill="#3a2c1e" stroke="#574431" strokeWidth="1.5" />
                <text x="58" y={bed.y + 50} fontSize="10" fill="#cbd5e1" opacity="0.85">
                  {bed.label}
                </text>

                {/* Chrysanthemum rows */}
                {Array.from({ length: 16 }, (_, idx) => {
                  const fx = 76 + idx * 50
                  const fy = bed.y + 22
                  const lit = bed.lamps.some((l) => l.isOn)
                  return (
                    <g key={idx}>
                      <line x1={fx} y1={fy + 16} x2={fx} y2={fy} stroke="#228b22" strokeWidth="2.5" />
                      <ellipse cx={fx - 6} cy={fy + 9} rx="5" ry="2.5" fill="#2e9e3c" />
                      <ellipse cx={fx + 6} cy={fy + 11} rx="5" ry="2.5" fill="#2e9e3c" />
                      <circle cx={fx} cy={fy - 2} r="7" fill={lit ? '#fde047' : '#ca8a04'} />
                      <circle cx={fx} cy={fy - 2} r="3" fill="#92400e" />
                    </g>
                  )
                })}

                {/* Overhead lamps on this bed */}
                {bed.lamps.map((lamp, idx) => {
                  const spacing = 740 / Math.max(1, bed.lamps.length)
                  const lx = 110 + idx * spacing + spacing / 2
                  const topY = bed.y - 54
                  return (
                    <g
                      key={lamp.id}
                      style={{ cursor: 'pointer' }}
                      onClick={() => toggleSingleLamp(lamp.id)}
                    >
                      {/* Light pole */}
                      <line x1={lx} y1={bed.y + 8} x2={lx} y2={topY} stroke="#64748b" strokeWidth="3" />
                      <line x1={lx - 10} y1={topY} x2={lx + 10} y2={topY} stroke="#94a3b8" strokeWidth="3" />

                      {/* Illumination Cone */}
                      {lamp.isOn && (
                        <polygon
                          points={`${lx - 8},${topY + 8} ${lx + 8},${topY + 8} ${lx + 58},${bed.y + 38} ${lx - 58},${bed.y + 38}`}
                          fill="url(#lampCone)"
                        />
                      )}

                      {/* Bulb */}
                      <circle
                        cx={lx}
                        cy={topY + 8}
                        r="7.5"
                        fill={lamp.isOn ? '#fef08a' : '#334155'}
                        stroke={lamp.isOn ? '#f59e0b' : '#64748b'}
                        strokeWidth="1.5"
                      />
                      <text x={lx} y={topY - 7} textAnchor="middle" fontSize="9.5" fill="#e2e8f0">
                        #{lamp.id}
                      </text>
                    </g>
                  )
                })}
              </g>
            ))}

            {/* Control Cabinet Box */}
            <g transform="translate(780, 174)">
              <rect width="108" height="54" rx="5" fill="#1e293b" stroke="#475569" strokeWidth="1.5" />
              <text x="54" y="18" textAnchor="middle" fontSize="9" fill="#94a3b8">
                VIETDUINO ESP32
              </text>
              <text x="54" y="33" textAnchor="middle" fontSize="10" fontWeight="700" fill="#38bdf8">
                {sim.mode} · {sim.hardwareProfile === 'mkes02_led' ? '5VDC' : '220VAC'}
              </text>
              <text x="54" y="46" textAnchor="middle" fontSize="8.5" fill="#10b981">
                {sim.running ? 'SIM RUNNING' : 'SIM PAUSED'}
              </text>
            </g>
          </svg>
        </div>

        {/* Control Inspector Column */}
        <div className="eng-panel garden-controls-panel">
          <h3>Thông Số Môi Trường & Lịch Chiếu</h3>

          <div className="control-group">
            <label>
              Cấu hình phần cứng
              <select
                value={sim.hardwareProfile}
                onChange={(e) => onChangeProfile(e.target.value as HardwareProfile)}
              >
                <option value="bh1750_relay">2× BH1750 + MKE-M05 Relay (AC 220V)</option>
                <option value="mkes02_led">2× MKE-S02 LDR + MKE-M01 LED (5VDC)</option>
                <option value="hybrid">Hỗn hợp (BH1750 + Relay & LED)</option>
              </select>
            </label>
          </div>

          <div className="control-group">
            <div className="row-between">
              <span>Thời gian RTC: <strong className="mono">{String(sim.hour).padStart(2, '0')}:{String(sim.minute).padStart(2, '0')}</strong></span>
              <div className="mini-btn-row">
                <button onClick={() => onUpdateSim((p) => ({ ...p, hour: 6, minute: 30 }))}>06:30</button>
                <button onClick={() => onUpdateSim((p) => ({ ...p, hour: 12, minute: 0 }))}>12:00</button>
                <button onClick={() => onUpdateSim((p) => ({ ...p, hour: 18, minute: 15 }))}>18:15</button>
                <button onClick={() => onUpdateSim((p) => ({ ...p, hour: 23, minute: 0 }))}>23:00</button>
              </div>
            </div>
            <input
              type="range"
              min={0}
              max={1439}
              value={sim.hour * 60 + sim.minute}
              onChange={(e) => {
                const total = Number(e.target.value)
                onUpdateSim((p) => ({
                  ...p,
                  hour: Math.floor(total / 60),
                  minute: total % 60,
                  second: 0,
                }))
              }}
            />
          </div>

          <div className="control-group">
            <span>Thời tiết môi trường</span>
            <div className="segmented-control full-w">
              {(
                [
                  { id: 'sunny', label: 'Nắng', Icon: Sun },
                  { id: 'cloudy', label: 'Nhiều mây', Icon: Cloud },
                  { id: 'rainy', label: 'Mưa', Icon: CloudRain },
                ] as const
              ).map(({ id, label, Icon }) => (
                <button
                  key={id}
                  className={sim.weather === id ? 'active' : ''}
                  onClick={() => onUpdateSim((p) => ({ ...p, weather: id as WeatherType }))}
                >
                  <Icon size={13} /> {label}
                </button>
              ))}
            </div>
          </div>

          <div className="control-group">
            <div className="row-between">
              <span>Độ sáng môi trường</span>
              <label className="inline-check">
                <input
                  type="checkbox"
                  checked={sim.autoAmbientFromClock}
                  onChange={(e) =>
                    onUpdateSim((p) => ({ ...p, autoAmbientFromClock: e.target.checked }))
                  }
                />
                Tự động theo giờ & thời tiết
              </label>
            </div>
            <input
              type="range"
              min={1}
              max={1000}
              disabled={sim.autoAmbientFromClock}
              value={Math.min(1000, Math.round(sim.ambientLux))}
              onChange={(e) =>
                onUpdateSim((p) => ({
                  ...p,
                  autoAmbientFromClock: false,
                  manualAmbientLux: Number(e.target.value),
                }))
              }
            />
            <small className="muted-sub mono">
              Hiện tại: {sim.ambientLux.toFixed(1)} lx · ADC1={sim.sensor1Adc}
            </small>
          </div>

          <div className="control-group">
            <div className="row-between">
              <span>Số lượng đèn mô phỏng: <strong>{sim.lampCount} bóng</strong></span>
              <input
                type="range"
                min={2}
                max={12}
                step={2}
                value={sim.lampCount}
                onChange={(e) => onChangeLampCount(Number(e.target.value))}
                style={{ width: 120 }}
              />
            </div>
            <div className="lamp-toggle-grid">
              {sim.lamps.map((lamp) => (
                <button
                  key={lamp.id}
                  className={`lamp-chip ${lamp.isOn ? 'on' : ''}`}
                  onClick={() => toggleSingleLamp(lamp.id)}
                  title="Nhấp để bật/tắt cưỡng bức (chuyển sang MANUAL)"
                >
                  <Lightbulb size={12} /> #{lamp.id} (L{lamp.zone}) · {lamp.isOn ? 'BẬT' : 'TẮT'}
                </button>
              ))}
            </div>
          </div>

          <div className="control-group">
            <span>Lịch chiếu sáng tự động (AUTO)</span>
            {([0, 1] as const).map((idx) => {
              const z = sim.zones[idx]
              return (
                <div className="schedule-row" key={z.id}>
                  <strong>Luống {z.id}</strong>
                  <label>
                    Bật
                    <input
                      type="number"
                      min={0}
                      max={23}
                      value={z.startHour}
                      onChange={(e) => updateZone(idx, { startHour: Math.min(23, Math.max(0, Number(e.target.value))) })}
                    />
                    h
                  </label>
                  <label>
                    Tắt
                    <input
                      type="number"
                      min={0}
                      max={23}
                      value={z.endHour}
                      onChange={(e) => updateZone(idx, { endHour: Math.min(23, Math.max(0, Number(e.target.value))) })}
                    />
                    h
                  </label>
                  <label>
                    Ngưỡng
                    <input
                      type="number"
                      min={1}
                      max={999}
                      value={z.luxThreshold}
                      onChange={(e) => updateZone(idx, { luxThreshold: Math.max(1, Number(e.target.value)) })}
                    />
                    lx
                  </label>
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
