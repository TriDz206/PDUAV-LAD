import type { SimulationState } from '../types/lab'
import { luxToAdc } from './simulation'

export type IotControlMode = 'MANUAL' | 'CYCLE' | 'SCHEDULE'

export type IotConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error'

export interface IotDeviceStatus {
  device: string
  ip: string
  rssi: number
  uptimeSec: number
  lastKey: string
  rtcOk: boolean
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  bh1Ok: boolean
  bh2Ok: boolean
  lux1: number
  lux2: number
  relayOn: boolean
  mode: IotControlMode
  onSec: number
  offSec: number
  remainSec: number
  startHour: number
  startMin: number
  endHour: number
  endMin: number
  luxThreshold: number
  useLux: boolean
}

export interface IotControlPayload {
  action?: 'reset'
  mode?: IotControlMode
  relay?: boolean
  onSec?: number
  offSec?: number
  startHour?: number
  startMin?: number
  endHour?: number
  endMin?: number
  luxThreshold?: number
  useLux?: boolean
}

export interface IotRtcPayload {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

const DEFAULT_TIMEOUT_MS = 3500

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(max, Math.max(min, Math.round(num)))
}

function toFiniteNumber(value: unknown, fallback: number): number {
  const num = Number(value)
  return Number.isFinite(num) ? num : fallback
}

function normalizeMode(value: unknown): IotControlMode {
  const upper = String(value ?? '').toUpperCase()
  if (upper === 'MANUAL' || upper === 'CYCLE' || upper === 'SCHEDULE') {
    return upper
  }
  return 'CYCLE'
}

export function normalizeDeviceBaseUrl(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) {
    throw new Error('Vui lòng nhập địa chỉ IP hoặc hostname của ESP32 (ví dụ: 192.168.1.50).')
  }

  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    throw new Error('Địa chỉ ESP32 không hợp lệ. Ví dụ đúng: 192.168.1.50 hoặc http://192.168.1.50')
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Chỉ hỗ trợ giao thức http:// hoặc https:// cho ESP32.')
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.origin}${normalizedPath}`
}

export function parseIotStatusPayload(raw: unknown): IotDeviceStatus {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Phản hồi JSON từ ESP32 không hợp lệ.')
  }

  const data = raw as Record<string, unknown>
  const rtcObj = (data.rtc && typeof data.rtc === 'object' ? data.rtc : {}) as Record<string, unknown>
  const schedObj = (data.schedule && typeof data.schedule === 'object'
    ? data.schedule
    : {}) as Record<string, unknown>

  const year = clampInt(rtcObj.year ?? data.year, 2000, 2099, 2026)
  const month = clampInt(rtcObj.month ?? data.month, 1, 12, 1)
  const day = clampInt(rtcObj.day ?? data.day, 1, 31, 1)
  const hour = clampInt(rtcObj.hour ?? data.hour, 0, 23, 0)
  const minute = clampInt(rtcObj.minute ?? data.minute, 0, 59, 0)
  const second = clampInt(rtcObj.second ?? data.second, 0, 59, 0)

  const lux1 = Math.max(-1, Number(toFiniteNumber(data.lux1, -1).toFixed(1)))
  const lux2 = Math.max(-1, Number(toFiniteNumber(data.lux2, -1).toFixed(1)))

  return {
    device: typeof data.device === 'string' && data.device.trim() ? data.device.trim() : 'ESP32-IoT',
    ip: typeof data.ip === 'string' ? data.ip.trim() : '',
    rssi: clampInt(data.rssi, -120, 0, -60),
    uptimeSec: Math.max(0, Math.floor(toFiniteNumber(data.uptimeSec ?? data.uptime, 0))),
    lastKey:
      typeof data.lastKey === 'string' && data.lastKey.trim().length > 0
        ? data.lastKey.trim().slice(0, 4)
        : '-',
    rtcOk: Boolean(rtcObj.ok ?? data.rtcOk ?? true),
    year,
    month,
    day,
    hour,
    minute,
    second,
    bh1Ok: Boolean(data.bh1Ok ?? lux1 >= 0),
    bh2Ok: Boolean(data.bh2Ok ?? lux2 >= 0),
    lux1,
    lux2,
    relayOn: Boolean(data.relayOn ?? data.relay),
    mode: normalizeMode(data.mode),
    onSec: clampInt(data.onSec, 1, 86400, 3),
    offSec: clampInt(data.offSec, 1, 86400, 3),
    remainSec: clampInt(data.remainSec, 0, 86400, 0),
    startHour: clampInt(schedObj.startHour ?? data.startHour, 0, 23, 18),
    startMin: clampInt(schedObj.startMin ?? data.startMin, 0, 59, 0),
    endHour: clampInt(schedObj.endHour ?? data.endHour, 0, 23, 6),
    endMin: clampInt(schedObj.endMin ?? data.endMin, 0, 59, 0),
    luxThreshold: Number(Math.max(0, toFiniteNumber(schedObj.luxThreshold ?? data.luxThreshold, 50)).toFixed(1)),
    useLux: Boolean(schedObj.useLux ?? data.useLux ?? false),
  }
}

export function buildControlFormBody(payload: IotControlPayload): URLSearchParams {
  const params = new URLSearchParams()
  if (payload.action) params.set('action', payload.action)
  if (payload.mode) params.set('mode', payload.mode)
  if (typeof payload.relay === 'boolean') params.set('relay', payload.relay ? '1' : '0')
  if (typeof payload.onSec === 'number') params.set('onSec', String(clampInt(payload.onSec, 1, 86400, 3)))
  if (typeof payload.offSec === 'number') params.set('offSec', String(clampInt(payload.offSec, 1, 86400, 3)))
  if (typeof payload.startHour === 'number') {
    params.set('startHour', String(clampInt(payload.startHour, 0, 23, 18)))
  }
  if (typeof payload.startMin === 'number') {
    params.set('startMin', String(clampInt(payload.startMin, 0, 59, 0)))
  }
  if (typeof payload.endHour === 'number') {
    params.set('endHour', String(clampInt(payload.endHour, 0, 23, 6)))
  }
  if (typeof payload.endMin === 'number') {
    params.set('endMin', String(clampInt(payload.endMin, 0, 59, 0)))
  }
  if (typeof payload.luxThreshold === 'number') {
    params.set('luxThreshold', String(Math.max(0, Number(payload.luxThreshold.toFixed(1)))))
  }
  if (typeof payload.useLux === 'boolean') {
    params.set('useLux', payload.useLux ? '1' : '0')
  }
  return params
}

export function buildRtcFormBody(payload: IotRtcPayload): URLSearchParams {
  const params = new URLSearchParams()
  params.set('year', String(clampInt(payload.year, 2000, 2099, 2026)))
  params.set('month', String(clampInt(payload.month, 1, 12, 1)))
  params.set('day', String(clampInt(payload.day, 1, 31, 1)))
  params.set('hour', String(clampInt(payload.hour, 0, 23, 0)))
  params.set('minute', String(clampInt(payload.minute, 0, 59, 0)))
  params.set('second', String(clampInt(payload.second, 0, 59, 0)))
  return params
}

export function applyIotStatusToSim(prev: SimulationState, status: IotDeviceStatus): SimulationState {
  const validLux1 = status.bh1Ok && status.lux1 >= 0 ? status.lux1 : prev.sensor1Lux
  const validLux2 = status.bh2Ok && status.lux2 >= 0 ? status.lux2 : prev.sensor2Lux

  let ambientLux = prev.ambientLux
  if (status.bh1Ok && status.bh2Ok && status.lux1 >= 0 && status.lux2 >= 0) {
    ambientLux = Number(((status.lux1 + status.lux2) / 2).toFixed(1))
  } else if (status.bh1Ok && status.lux1 >= 0) {
    ambientLux = status.lux1
  } else if (status.bh2Ok && status.lux2 >= 0) {
    ambientLux = status.lux2
  }

  const nextLamps = prev.lamps.map((lamp) => ({
    ...lamp,
    isOn: status.relayOn,
    manualOn: status.mode === 'MANUAL' ? status.relayOn : lamp.manualOn,
  }))

  const nextZones: SimulationState['zones'] = [
    {
      ...prev.zones[0],
      startHour: status.startHour,
      startMin: status.startMin,
      endHour: status.endHour,
      endMin: status.endMin,
      luxThreshold: status.luxThreshold,
    },
    prev.zones[1],
  ]

  const loadPowerW = Number(
    nextLamps.reduce((sum, l) => sum + (l.isOn ? l.powerWatts : 0), 0).toFixed(2),
  )

  return {
    ...prev,
    running: true,
    simTag: 'LIVE HARDWARE',
    year: status.rtcOk ? status.year : prev.year,
    month: status.rtcOk ? status.month : prev.month,
    day: status.rtcOk ? status.day : prev.day,
    hour: status.rtcOk ? status.hour : prev.hour,
    minute: status.rtcOk ? status.minute : prev.minute,
    second: status.rtcOk ? status.second : prev.second,
    uptimeSeconds: status.uptimeSec,
    ambientLux,
    sensor1Lux: validLux1,
    sensor2Lux: validLux2,
    sensor1Adc: luxToAdc(validLux1),
    sensor2Adc: luxToAdc(validLux2),
    mode: status.mode === 'MANUAL' ? 'MANUAL' : 'AUTO',
    lamps: nextLamps,
    zones: nextZones,
    loadPowerW,
    loadCurrentA: Number((loadPowerW / 5).toFixed(2)),
    lastKeyPressed: status.lastKey,
    rtcBackupOk: status.rtcOk,
    esp32Status: 'ONLINE [LIVE WI-FI]',
  }
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<unknown> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, { ...init, signal: controller.signal })
    if (!response.ok) {
      throw new Error(`ESP32 trả về HTTP ${response.status}`)
    }
    return (await response.json()) as unknown
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(`Hết thời gian chờ (${timeoutMs}ms). Kiểm tra lại IP ESP32 và mạng Wi-Fi.`, {
        cause: err,
      })
    }
    if (err instanceof TypeError) {
      throw new Error(
        'Không thể kết nối tới ESP32. Kiểm tra máy tính và ESP32 có chung mạng Wi-Fi và IP đã đúng chưa.',
        { cause: err },
      )
    }
    throw err
  } finally {
    window.clearTimeout(timer)
  }
}

export async function fetchIotStatus(
  baseUrl: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<IotDeviceStatus> {
  const cleanUrl = normalizeDeviceBaseUrl(baseUrl)
  const raw = await fetchJsonWithTimeout(`${cleanUrl}/api/status`, { method: 'GET' }, timeoutMs)
  return parseIotStatusPayload(raw)
}

export async function sendIotControl(
  baseUrl: string,
  payload: IotControlPayload,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<IotDeviceStatus> {
  const cleanUrl = normalizeDeviceBaseUrl(baseUrl)
  const body = buildControlFormBody(payload)
  const raw = await fetchJsonWithTimeout(
    `${cleanUrl}/api/control`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: body.toString(),
    },
    timeoutMs,
  )
  return parseIotStatusPayload(raw)
}

export async function sendIotRtcSync(
  baseUrl: string,
  payload: IotRtcPayload,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<IotDeviceStatus> {
  const cleanUrl = normalizeDeviceBaseUrl(baseUrl)
  const body = buildRtcFormBody(payload)
  const raw = await fetchJsonWithTimeout(
    `${cleanUrl}/api/rtc`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: body.toString(),
    },
    timeoutMs,
  )
  return parseIotStatusPayload(raw)
}
