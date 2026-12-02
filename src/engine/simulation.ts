import type {
  HardwareProfile,
  LampUnit,
  ScheduleZone,
  SimulationState,
  TelemetryPoint,
  WeatherType,
} from '../types/lab'

export function toMinutes(hour: number, minute: number): number {
  return hour * 60 + minute
}

export function isWithinSchedule(nowMin: number, startMin: number, endMin: number): boolean {
  if (startMin === endMin) return false
  if (startMin < endMin) {
    return nowMin >= startMin && nowMin < endMin
  }
  return nowMin >= startMin || nowMin < endMin
}

export function computeAmbientLux(hour: number, minute: number, weather: WeatherType): number {
  const h = hour + minute / 60
  let baseLux = 2
  if (h >= 5.5 && h <= 18.5) {
    const phase = ((h - 5.5) / 13) * Math.PI
    baseLux = 15 + Math.pow(Math.sin(phase), 1.35) * 42000
  } else if (h >= 18.5 && h < 19.25) {
    baseLux = 15 * (1 - (h - 18.5) / 0.75) + 1.5
  } else if (h >= 4.75 && h < 5.5) {
    baseLux = 1.5 + ((h - 4.75) / 0.75) * 13.5
  }

  const weatherFactor = weather === 'sunny' ? 1 : weather === 'cloudy' ? 0.38 : 0.14
  return Math.max(0.5, Number((baseLux * weatherFactor).toFixed(1)))
}

export function luxToAdc(lux: number): number {
  // MKE-S02 LDR logarithmic response mapped cleanly into ESP32 12-bit ADC (0..4095)
  const normalized = Math.log10(Math.max(1, lux) + 1) / Math.log10(45001)
  return Math.min(4095, Math.max(40, Math.round(normalized * 4095)))
}

export function buildLamps(count: number, profile: HardwareProfile, prev?: LampUnit[]): LampUnit[] {
  const wattsPerLamp = profile === 'mkes02_led' ? 0.1 : 9.0
  const gpios = [16, 17, 25, 26, 27, 14, 13, 23, 19, 18, 32, 33]
  return Array.from({ length: count }, (_, idx) => {
    const id = idx + 1
    const zone: 1 | 2 = idx % 2 === 0 ? 1 : 2
    const existing = prev?.find((l) => l.id === id)
    return {
      id,
      zone,
      label: `Đèn L${zone}-${Math.floor(idx / 2) + 1}`,
      gpio: gpios[idx % gpios.length],
      manualOn: existing ? existing.manualOn : false,
      isOn: existing ? existing.isOn : false,
      powerWatts: wattsPerLamp,
    }
  })
}

export function createInitialSimState(): SimulationState {
  const zones: [ScheduleZone, ScheduleZone] = [
    {
      id: 1,
      name: 'Luống Hoa Cúc 1',
      startHour: 18,
      startMin: 0,
      endHour: 22,
      endMin: 0,
      luxThreshold: 55,
      adcThreshold: 1450,
    },
    {
      id: 2,
      name: 'Luống Hoa Cúc 2',
      startHour: 18,
      startMin: 0,
      endHour: 2,
      endMin: 0,
      luxThreshold: 55,
      adcThreshold: 1450,
    },
  ]

  const state: SimulationState = {
    running: false,
    simTag: 'SIMULATION',
    speedMultiplier: 60,
    year: 2026,
    month: 12,
    day: 1,
    hour: 18,
    minute: 15,
    second: 0,
    uptimeSeconds: 0,
    weather: 'cloudy',
    autoAmbientFromClock: true,
    manualAmbientLux: 12,
    ambientLux: 12,
    sensor1Lux: 12,
    sensor2Lux: 10.8,
    sensor1Adc: 940,
    sensor2Adc: 900,
    mode: 'AUTO',
    hardwareProfile: 'bh1750_relay',
    lampCount: 4,
    lamps: buildLamps(4, 'bh1750_relay'),
    zones,
    busVoltageV: 5.0,
    acVoltageV: 220.0,
    loadCurrentA: 0.16,
    loadPowerW: 1.4,
    energyWh: 0,
    solarIrradianceWm2: 0,
    solarPowerW: 0,
    batterySocPct: 84.5,
    batteryVoltageV: 12.68,
    batteryState: 'FLOAT',
    lcdPage: 0,
    lastKeyPressed: '-',
    keypadBuffer: '',
    editTarget: 'NONE',
    rtcBackupOk: true,
    esp32Status: 'PAUSED [SIM]',
  }

  return evaluateSimulationOutputs(state)
}

export function evaluateSimulationOutputs(state: SimulationState): SimulationState {
  const ambientLux = state.autoAmbientFromClock
    ? computeAmbientLux(state.hour, state.minute, state.weather)
    : state.manualAmbientLux

  const sensor1Lux = Number(ambientLux.toFixed(1))
  const sensor2Lux = Number(Math.max(0.5, ambientLux * 0.94).toFixed(1))
  const sensor1Adc = luxToAdc(sensor1Lux)
  const sensor2Adc = luxToAdc(sensor2Lux)

  const nowMin = toMinutes(state.hour, state.minute)

  const lamps = state.lamps.map((lamp) => {
    const zone = state.zones[lamp.zone - 1]
    if (state.mode === 'MANUAL') {
      return { ...lamp, isOn: lamp.manualOn }
    }
    const inSchedule = isWithinSchedule(
      nowMin,
      toMinutes(zone.startHour, zone.startMin),
      toMinutes(zone.endHour, zone.endMin),
    )
    const sensorDark =
      state.hardwareProfile === 'mkes02_led'
        ? (lamp.zone === 1 ? sensor1Adc : sensor2Adc) < zone.adcThreshold
        : (lamp.zone === 1 ? sensor1Lux : sensor2Lux) < zone.luxThreshold
    return { ...lamp, isOn: inSchedule && sensorDark }
  })

  const activeLamps = lamps.filter((l) => l.isOn)
  const baseLogicPowerW = 1.15 // Vietduino ESP32 + MKE-B03 + LCD2004 + RTC + 2 sensors
  const relayCoilW =
    state.hardwareProfile !== 'mkes02_led' ? activeLamps.length * 0.38 : 0
  const lampPowerW = activeLamps.reduce((sum, l) => sum + l.powerWatts, 0)
  const loadPowerW = Number((baseLogicPowerW + relayCoilW + lampPowerW).toFixed(2))

  const acActiveW = state.hardwareProfile === 'mkes02_led' ? 0 : lampPowerW
  const dcLogicW = baseLogicPowerW + relayCoilW + (state.hardwareProfile === 'mkes02_led' ? lampPowerW : 0)

  const busVoltageV = 5.0
  const acVoltageV = state.hardwareProfile === 'mkes02_led' ? 0 : 220
  const dcCurrentA = dcLogicW / busVoltageV
  const acCurrentA = acVoltageV > 0 ? acActiveW / acVoltageV : 0
  const loadCurrentA = Number((dcCurrentA + acCurrentA).toFixed(3))

  const solarIrradianceWm2 = Number(
    Math.min(950, (ambientLux / 42000) * 900).toFixed(1),
  )
  const solarPowerW = Number(((solarIrradianceWm2 / 1000) * 30 * 0.82).toFixed(2))
  const netPowerW = solarPowerW - loadPowerW
  const batteryState: SimulationState['batteryState'] =
    netPowerW > 0.6 ? 'CHARGING' : netPowerW < -0.6 ? 'DISCHARGING' : 'FLOAT'
  const batteryVoltageV = Number((11.6 + (state.batterySocPct / 100) * 1.4).toFixed(2))

  return {
    ...state,
    ambientLux,
    sensor1Lux,
    sensor2Lux,
    sensor1Adc,
    sensor2Adc,
    lamps,
    busVoltageV,
    acVoltageV,
    loadCurrentA,
    loadPowerW,
    solarIrradianceWm2,
    solarPowerW,
    batteryState,
    batteryVoltageV,
    esp32Status: state.running ? 'ONLINE [SIM]' : 'PAUSED [SIM]',
  }
}

export function advanceSimulationTick(
  state: SimulationState,
  realDeltaSec = 1,
): SimulationState {
  if (!state.running) return state

  const simDeltaSec = realDeltaSec * state.speedMultiplier
  let totalSec =
    state.hour * 3600 + state.minute * 60 + state.second + Math.round(simDeltaSec)
  const dayCarry = Math.floor(totalSec / 86400)
  totalSec = ((totalSec % 86400) + 86400) % 86400

  const hour = Math.floor(totalSec / 3600)
  const minute = Math.floor((totalSec % 3600) / 60)
  const second = totalSec % 60

  let day = state.day + dayCarry
  let month = state.month
  let year = state.year
  const daysInMonth = new Date(year, month, 0).getDate()
  if (day > daysInMonth) {
    day = 1
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
  }

  const next = evaluateSimulationOutputs({
    ...state,
    year,
    month,
    day,
    hour,
    minute,
    second,
    uptimeSeconds: state.uptimeSeconds + realDeltaSec,
  })

  const deltaHours = simDeltaSec / 3600
  const addedWh = next.loadPowerW * deltaHours
  const batteryCapacityWh = 12 * 12 // 12V 12Ah backup battery = 144Wh (SIMULATION)
  const netDeltaWh = (next.solarPowerW - next.loadPowerW) * deltaHours
  const batterySocPct = Math.min(
    100,
    Math.max(10, Number((next.batterySocPct + (netDeltaWh / batteryCapacityWh) * 100).toFixed(2))),
  )

  return {
    ...next,
    energyWh: Number((state.energyWh + addedWh).toFixed(3)),
    batterySocPct,
  }
}

export function buildTelemetryPoint(state: SimulationState): TelemetryPoint {
  const z1On = state.lamps.some((l) => l.zone === 1 && l.isOn) ? 1 : 0
  const z2On = state.lamps.some((l) => l.zone === 2 && l.isOn) ? 1 : 0
  return {
    tLabel: `${String(state.hour).padStart(2, '0')}:${String(state.minute).padStart(2, '0')}:${String(state.second).padStart(2, '0')}`,
    timestampSec: state.uptimeSeconds,
    lux1: state.sensor1Lux,
    lux2: state.sensor2Lux,
    adc1: state.sensor1Adc,
    adc2: state.sensor2Adc,
    lamp1On: z1On,
    lamp2On: z2On,
    voltageV: state.acVoltageV > 0 && (z1On || z2On) ? state.acVoltageV : state.busVoltageV,
    currentA: state.loadCurrentA,
    powerW: state.loadPowerW,
    energyWh: state.energyWh,
    batterySocPct: state.batterySocPct,
    solarPowerW: state.solarPowerW,
  }
}

export function getLcd2004Lines(state: SimulationState): [string, string, string, string] {
  const pad = (text: string) => text.slice(0, 20).padEnd(20, ' ')
  const hh = String(state.hour).padStart(2, '0')
  const mm = String(state.minute).padStart(2, '0')
  const ss = String(state.second).padStart(2, '0')
  const dd = String(state.day).padStart(2, '0')
  const mo = String(state.month).padStart(2, '0')

  const z1On = state.lamps.some((l) => l.zone === 1 && l.isOn)
  const z2On = state.lamps.some((l) => l.zone === 2 && l.isOn)

  if (state.editTarget !== 'NONE') {
    const labelMap: Record<SimulationState['editTarget'], string> = {
      NONE: '',
      Z1_START: 'CAI BAT LUONG 1 (HHMM)',
      Z1_END: 'CAI TAT LUONG 1 (HHMM)',
      Z2_START: 'CAI BAT LUONG 2 (HHMM)',
      Z2_END: 'CAI TAT LUONG 2 (HHMM)',
      LUX_TH: 'NGUONG LUX TOI (0-999)',
    }
    return [
      pad('== CAI DAT KEYPAD =='),
      pad(labelMap[state.editTarget]),
      pad(`Nhap: ${state.keypadBuffer || '_'}`),
      pad('#:Luu  *:Huy  D:Tiep'),
    ]
  }

  if (state.lcdPage === 1) {
    return [
      pad(`NGUON & NANG LUONG`),
      pad(`U:${state.busVoltageV.toFixed(1)}V/${state.acVoltageV}V I:${state.loadCurrentA.toFixed(2)}A`),
      pad(`P:${state.loadPowerW.toFixed(1)}W E:${state.energyWh.toFixed(1)}Wh`),
      pad(`Pin:${state.batterySocPct.toFixed(0)}% PV:${state.solarPowerW.toFixed(1)}W`),
    ]
  }

  if (state.lcdPage === 2) {
    const z1 = state.zones[0]
    const z2 = state.zones[1]
    return [
      pad(`LICH CHIEU HOA CUC`),
      pad(`L1:${String(z1.startHour).padStart(2, '0')}:${String(z1.startMin).padStart(2, '0')}-${String(z1.endHour).padStart(2, '0')}:${String(z1.endMin).padStart(2, '0')}`),
      pad(`L2:${String(z2.startHour).padStart(2, '0')}:${String(z2.startMin).padStart(2, '0')}-${String(z2.endHour).padStart(2, '0')}:${String(z2.endMin).padStart(2, '0')}`),
      pad(`Nguong:${z1.luxThreshold}lx Key:${state.lastKeyPressed}`),
    ]
  }

  const lightText =
    state.hardwareProfile === 'mkes02_led'
      ? `ADC:${state.sensor1Adc}/${state.sensor2Adc}`
      : `LUX:${Math.round(state.sensor1Lux)}/${Math.round(state.sensor2Lux)}`

  return [
    pad(`${dd}/${mo} ${hh}:${mm}:${ss} [${state.mode === 'AUTO' ? 'AUTO' : 'TAY '}]`),
    pad(lightText),
    pad(`D1:${z1On ? 'BAT' : 'TAT'} D2:${z2On ? 'BAT' : 'TAT'} (${state.weather === 'sunny' ? 'Nang' : state.weather === 'cloudy' ? 'May' : 'Mua'})`),
    pad(`A:Mode B/C:Den D:Page`),
  ]
}

export function handleKeypadPress(state: SimulationState, key: string): SimulationState {
  const nextBase: SimulationState = { ...state, lastKeyPressed: key }

  if (state.editTarget !== 'NONE') {
    if (key >= '0' && key <= '9') {
      const nextBuf = (state.keypadBuffer + key).slice(0, 4)
      return { ...nextBase, keypadBuffer: nextBuf }
    }
    if (key === '*') {
      return { ...nextBase, editTarget: 'NONE', keypadBuffer: '' }
    }
    if (key === '#') {
      const val = state.keypadBuffer
      const z1 = { ...state.zones[0] }
      const z2 = { ...state.zones[1] }

      if (state.editTarget === 'LUX_TH' && val.length > 0) {
        const th = Math.min(999, Math.max(1, Number(val)))
        z1.luxThreshold = th
        z2.luxThreshold = th
      } else if (val.length === 4) {
        const hh = Math.min(23, Number(val.slice(0, 2)))
        const mm = Math.min(59, Number(val.slice(2, 4)))
        if (state.editTarget === 'Z1_START') {
          z1.startHour = hh
          z1.startMin = mm
        } else if (state.editTarget === 'Z1_END') {
          z1.endHour = hh
          z1.endMin = mm
        } else if (state.editTarget === 'Z2_START') {
          z2.startHour = hh
          z2.startMin = mm
        } else if (state.editTarget === 'Z2_END') {
          z2.endHour = hh
          z2.endMin = mm
        }
      }
      return evaluateSimulationOutputs({
        ...nextBase,
        zones: [z1, z2],
        editTarget: 'NONE',
        keypadBuffer: '',
      })
    }
    if (key === 'D') {
      const order: SimulationState['editTarget'][] = [
        'Z1_START',
        'Z1_END',
        'Z2_START',
        'Z2_END',
        'LUX_TH',
        'NONE',
      ]
      const idx = order.indexOf(state.editTarget)
      return {
        ...nextBase,
        editTarget: order[(idx + 1) % order.length],
        keypadBuffer: '',
      }
    }
    return nextBase
  }

  if (key === 'A') {
    return evaluateSimulationOutputs({
      ...nextBase,
      mode: state.mode === 'AUTO' ? 'MANUAL' : 'AUTO',
    })
  }
  if (key === 'B') {
    const anyZ1On = state.lamps.some((l) => l.zone === 1 && l.manualOn)
    return evaluateSimulationOutputs({
      ...nextBase,
      mode: 'MANUAL',
      lamps: state.lamps.map((l) => (l.zone === 1 ? { ...l, manualOn: !anyZ1On } : l)),
    })
  }
  if (key === 'C') {
    const anyZ2On = state.lamps.some((l) => l.zone === 2 && l.manualOn)
    return evaluateSimulationOutputs({
      ...nextBase,
      mode: 'MANUAL',
      lamps: state.lamps.map((l) => (l.zone === 2 ? { ...l, manualOn: !anyZ2On } : l)),
    })
  }
  if (key === 'D') {
    return { ...nextBase, lcdPage: ((state.lcdPage + 1) % 3) as 0 | 1 | 2 }
  }
  if (key === '#') {
    return { ...nextBase, editTarget: 'Z1_START', keypadBuffer: '' }
  }
  if (key === '*') {
    return { ...nextBase, editTarget: 'LUX_TH', keypadBuffer: '' }
  }
  if (key === '1' || key === '2' || key === '3' || key === '4') {
    const idx = Number(key) - 1
    if (idx < state.lamps.length) {
      return evaluateSimulationOutputs({
        ...nextBase,
        mode: 'MANUAL',
        lamps: state.lamps.map((l, i) => (i === idx ? { ...l, manualOn: !l.manualOn } : l)),
      })
    }
  }

  return nextBase
}
