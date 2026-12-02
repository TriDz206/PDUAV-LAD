import { useState } from 'react'

export function EngineeringCalculatorView() {
  // 1. Power & Energy
  const [voltage, setVoltage] = useState(220)
  const [current, setCurrent] = useState(0.25)
  const [cosphi, setCosphi] = useState(0.9)
  const [hoursPerDay, setHoursPerDay] = useState(4)
  const [isAc, setIsAc] = useState(true)
  const [pricePerKwh, setPricePerKwh] = useState(2500)

  const powerW = isAc ? voltage * current * cosphi : voltage * current
  const energyDayWh = powerW * hoursPerDay
  const energyMonthKwh = (energyDayWh * 30) / 1000
  const costMonthVnd = energyMonthKwh * pricePerKwh

  // 2. LED Current Limiting Resistor
  const [vSource, setVSource] = useState(5)
  const [vForward, setVForward] = useState(2.1)
  const [iLedMa, setILedMa] = useState(15)
  const rOhms = iLedMa > 0 ? Math.max(0, (vSource - vForward) / (iLedMa / 1000)) : 0
  const pResistorW = Math.pow(iLedMa / 1000, 2) * rOhms

  // 3. Battery & Solar Sizing
  const [battV, setBattV] = useState(12)
  const [battAh, setBattAh] = useState(12)
  const [dod, setDod] = useState(0.8)
  const [invEff, setInvEff] = useState(0.88)
  const [loadSysW, setLoadSysW] = useState(20)
  const [solarWp, setSolarWp] = useState(30)
  const [sunHours, setSunHours] = useState(4.5)
  const [pvLoss, setPvLoss] = useState(0.78)

  const usableBattWh = battV * battAh * dod * invEff
  const runtimeHours = loadSysW > 0 ? usableBattWh / loadSysW : 0
  const dailySolarWh = solarWp * sunHours * pvLoss

  // 4. System Efficiency & Wire Voltage Drop
  const [pIn, setPIn] = useState(25)
  const [pOut, setPOut] = useState(21.5)
  const [wireLenM, setWireLenM] = useState(15)
  const [wireAreaMm2, setWireAreaMm2] = useState(0.75)
  const [wireCurrentA, setWireCurrentA] = useState(1.5)

  const effPct = pIn > 0 ? (pOut / pIn) * 100 : 0
  const lossW = Math.max(0, pIn - pOut)
  // Copper resistivity rho = 0.0172 Ohm*mm2/m
  const wireResOhm = wireAreaMm2 > 0 ? (2 * wireLenM * 0.0172) / wireAreaMm2 : 0
  const deltaV = wireCurrentA * wireResOhm

  return (
    <div className="workspace-scroll">
      <div className="view-header-bar">
        <div>
          <h2>Tính Toán Kỹ Thuật Hệ Thống Chiếu Sáng</h2>
          <p className="view-subtitle">
            Công cụ tính toán công suất, điện năng, điện trở LED, pin dự phòng, năng lượng mặt trời, hiệu suất và tổn hao dây dẫn kèm công thức chuẩn.
          </p>
        </div>
      </div>

      <div className="calc-grid">
        {/* 1. Power, Current, Voltage & Energy */}
        <div className="eng-panel calc-card">
          <h3>1. Công suất, Dòng điện & Điện năng</h3>
          <div className="calc-inputs">
            <label>
              Loại nguồn
              <select value={isAc ? 'ac' : 'dc'} onChange={(e) => setIsAc(e.target.value === 'ac')}>
                <option value="ac">Xoay chiều AC (P = U × I × cosφ)</option>
                <option value="dc">Một chiều DC (P = U × I)</option>
              </select>
            </label>
            <label>
              Điện áp U (V)
              <input type="number" value={voltage} onChange={(e) => setVoltage(Number(e.target.value))} />
            </label>
            <label>
              Dòng điện I (A)
              <input type="number" step="0.01" value={current} onChange={(e) => setCurrent(Number(e.target.value))} />
            </label>
            {isAc && (
              <label>
                Hệ số công suất cosφ
                <input type="number" step="0.05" max={1} min={0.1} value={cosphi} onChange={(e) => setCosphi(Number(e.target.value))} />
              </label>
            )}
            <label>
              Số giờ bật / ngày (h)
              <input type="number" step="0.5" value={hoursPerDay} onChange={(e) => setHoursPerDay(Number(e.target.value))} />
            </label>
            <label>
              Đơn giá điện (đ/kWh)
              <input type="number" step="100" value={pricePerKwh} onChange={(e) => setPricePerKwh(Number(e.target.value))} />
            </label>
          </div>
          <div className="calc-result">
            <div><span>Công suất P:</span> <strong className="mono">{powerW.toFixed(2)} W</strong></div>
            <div><span>Điện năng / ngày:</span> <strong className="mono">{energyDayWh.toFixed(1)} Wh</strong></div>
            <div><span>Điện năng / tháng (30 ngày):</span> <strong className="mono">{energyMonthKwh.toFixed(2)} kWh</strong></div>
            <div><span>Chi phí ước tính / tháng:</span> <strong className="mono">{Math.round(costMonthVnd).toLocaleString()} đ</strong></div>
          </div>
          <p className="formula-note">
            Công thức: P = {isAc ? 'U × I × cosφ' : 'U × I'} · E(kWh) = (P × t) / 1000. Dùng cho đèn AC 220V qua Relay MKE-M05 hoặc đèn DC 5V/12V.
          </p>
        </div>

        {/* 2. LED Resistor */}
        <div className="eng-panel calc-card">
          <h3>2. Tính Điện trở Hạn dòng LED</h3>
          <div className="calc-inputs">
            <label>
              Điện áp nguồn Vs (V)
              <input type="number" step="0.1" value={vSource} onChange={(e) => setVSource(Number(e.target.value))} />
            </label>
            <label>
              Điện áp thuận LED Vf (V)
              <input type="number" step="0.1" value={vForward} onChange={(e) => setVForward(Number(e.target.value))} />
            </label>
            <label>
              Dòng định mức LED If (mA)
              <input type="number" step="1" value={iLedMa} onChange={(e) => setILedMa(Number(e.target.value))} />
            </label>
          </div>
          <div className="calc-result">
            <div><span>Giá trị điện trở R:</span> <strong className="mono">{rOhms.toFixed(1)} Ω</strong></div>
            <div><span>Công suất tỏa nhiệt P_R:</span> <strong className="mono">{(pResistorW * 1000).toFixed(1)} mW</strong></div>
            <div><span>Gợi ý trở chuẩn E24:</span> <strong className="mono">{rOhms <= 220 ? '220 Ω' : rOhms <= 330 ? '330 Ω' : `${Math.ceil(rOhms / 10) * 10} Ω`} (1/4W)</strong></div>
          </div>
          <p className="formula-note">
            Công thức: R = (Vs − Vf) / If · P_R = If² × R. Lưu ý: Module MKE-M01 đã tích hợp sẵn điện trở và transistor bảo vệ GPIO.
          </p>
        </div>

        {/* 3. Battery & Solar */}
        <div className="eng-panel calc-card">
          <h3>3. Pin, Solar & Thời gian hoạt động</h3>
          <div className="calc-inputs">
            <label>
              Điện áp Pin (V)
              <input type="number" value={battV} onChange={(e) => setBattV(Number(e.target.value))} />
            </label>
            <label>
              Dung lượng Pin (Ah)
              <input type="number" value={battAh} onChange={(e) => setBattAh(Number(e.target.value))} />
            </label>
            <label>
              Độ xả sâu DoD (0.5–0.9)
              <input type="number" step="0.05" value={dod} onChange={(e) => setDod(Number(e.target.value))} />
            </label>
            <label>
              Hiệu suất chuyển đổi η
              <input type="number" step="0.02" value={invEff} onChange={(e) => setInvEff(Number(e.target.value))} />
            </label>
            <label>
              Công suất tải hệ thống (W)
              <input type="number" value={loadSysW} onChange={(e) => setLoadSysW(Number(e.target.value))} />
            </label>
            <label>
              Tấm Solar (Wp) & Giờ nắng (h)
              <div className="two-inline">
                <input type="number" value={solarWp} onChange={(e) => setSolarWp(Number(e.target.value))} />
                <input type="number" step="0.5" value={sunHours} onChange={(e) => setSunHours(Number(e.target.value))} />
              </div>
            </label>
            <label>
              Hệ số tổn hao Solar
              <input type="number" step="0.02" value={pvLoss} onChange={(e) => setPvLoss(Number(e.target.value))} />
            </label>
          </div>
          <div className="calc-result">
            <div><span>Năng lượng khả dụng Pin:</span> <strong className="mono">{usableBattWh.toFixed(1)} Wh</strong></div>
            <div><span>Thời gian dự phòng:</span> <strong className="mono">{runtimeHours.toFixed(2)} giờ</strong></div>
            <div><span>Sản lượng Solar / ngày:</span> <strong className="mono">{dailySolarWh.toFixed(1)} Wh/ngày</strong></div>
          </div>
          <p className="formula-note">
            Công thức: t(h) = (V × Ah × DoD × η) / P_tải · E_solar = Wp × Giờ_nắng × k_tổn_hao.
          </p>
        </div>

        {/* 4. Efficiency & Loss */}
        <div className="eng-panel calc-card">
          <h3>4. Hiệu suất & Tổn hao dây dẫn</h3>
          <div className="calc-inputs">
            <label>
              Công suất đầu vào P_in (W)
              <input type="number" step="0.5" value={pIn} onChange={(e) => setPIn(Number(e.target.value))} />
            </label>
            <label>
              Công suất đầu ra P_out (W)
              <input type="number" step="0.5" value={pOut} onChange={(e) => setPOut(Number(e.target.value))} />
            </label>
            <label>
              Chiều dài tuyến dây 1 chiều (m)
              <input type="number" value={wireLenM} onChange={(e) => setWireLenM(Number(e.target.value))} />
            </label>
            <label>
              Tiết diện lõi đồng (mm²)
              <input type="number" step="0.25" value={wireAreaMm2} onChange={(e) => setWireAreaMm2(Number(e.target.value))} />
            </label>
            <label>
              Dòng qua dây (A)
              <input type="number" step="0.1" value={wireCurrentA} onChange={(e) => setWireCurrentA(Number(e.target.value))} />
            </label>
          </div>
          <div className="calc-result">
            <div><span>Hiệu suất hệ thống η:</span> <strong className="mono">{effPct.toFixed(1)}%</strong></div>
            <div><span>Tổn hao công suất ΔP:</span> <strong className="mono">{lossW.toFixed(2)} W</strong></div>
            <div><span>Điện trở 2 sợi dây:</span> <strong className="mono">{wireResOhm.toFixed(3)} Ω</strong></div>
            <div><span>Sụt áp trên dây ΔU:</span> <strong className="mono">{deltaV.toFixed(3)} V ({(deltaV * wireCurrentA).toFixed(2)} W)</strong></div>
          </div>
          <p className="formula-note">
            Công thức: η = (P_out / P_in) × 100% · R_dây = 2 × L × ρ / S (ρ_Cu = 0.0172 Ω·mm²/m) · ΔU = I × R_dây.
          </p>
        </div>
      </div>
    </div>
  )
}
