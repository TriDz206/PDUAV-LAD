import type { IotControlPayload, IotDeviceStatus, IotRtcPayload } from './iotClient'
import { buildControlFormBody, buildRtcFormBody, parseIotStatusPayload } from './iotClient'

export interface MqttConnectionConfig {
  brokerUrl: string
  deviceId: string
  devicePin: string
  username?: string
  password?: string
}

export interface MqttTopics {
  status: string
  cmd: string
  rtc: string
  lwt: string
}

export type MqttPacket =
  | { type: 'CONNACK'; returnCode: number }
  | { type: 'PUBLISH'; topic: string; payload: string }
  | { type: 'SUBACK'; packetId: number }
  | { type: 'PINGRESP' }

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export const DEFAULT_MQTT_BROKER_URL = 'wss://broker.emqx.io:8084/mqtt'
export const DEFAULT_MQTT_DEVICE_ID = 'pduav-esp32-01'

export function sanitizeDeviceId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
  if (!cleaned) {
    throw new Error('Mã thiết bị (Device ID) không hợp lệ. Chỉ dùng chữ, số, "-" hoặc "_".')
  }
  return cleaned
}

export function normalizeBrokerUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new Error('Vui lòng nhập địa chỉ MQTT Broker (ví dụ: wss://broker.emqx.io:8084/mqtt).')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (err) {
    throw new Error('URL MQTT Broker không hợp lệ. Phải bắt đầu bằng wss:// hoặc ws://', {
      cause: err,
    })
  }
  if (parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:') {
    throw new Error('Trình duyệt chỉ kết nối được MQTT qua giao thức wss:// hoặc ws://.')
  }
  return parsed.toString()
}

export function getMqttTopics(deviceId: string): MqttTopics {
  const cleanId = sanitizeDeviceId(deviceId)
  return {
    status: `pduav/${cleanId}/status`,
    cmd: `pduav/${cleanId}/cmd`,
    rtc: `pduav/${cleanId}/rtc`,
    lwt: `pduav/${cleanId}/lwt`,
  }
}

export function buildMqttControlMessage(payload: IotControlPayload, pin: string): string {
  const params = buildControlFormBody(payload)
  if (pin.trim()) params.set('pin', pin.trim())
  return params.toString()
}

export function buildMqttRtcMessage(payload: IotRtcPayload, pin: string): string {
  const params = buildRtcFormBody(payload)
  if (pin.trim()) params.set('pin', pin.trim())
  return params.toString()
}

// ================= MQTT 3.1.1 BINARY CODEC (ZERO-DEPENDENCY) =================
function encodeRemainingLength(len: number): number[] {
  const out: number[] = []
  let x = len
  do {
    let byte = x % 128
    x = Math.floor(x / 128)
    if (x > 0) byte |= 0x80
    out.push(byte)
  } while (x > 0)
  return out
}

function encodeUtf8Field(str: string): Uint8Array<ArrayBuffer> {
  const bytes = encoder.encode(str)
  const out = new Uint8Array(new ArrayBuffer(2 + bytes.length))
  out[0] = (bytes.length >> 8) & 0xff
  out[1] = bytes.length & 0xff
  out.set(bytes, 2)
  return out
}

function concatBytes(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, p) => sum + p.length, 0)
  const out = new Uint8Array(new ArrayBuffer(total))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export function encodeConnectPacket(opts: {
  clientId: string
  keepAliveSec?: number
  username?: string
  password?: string
}): Uint8Array<ArrayBuffer> {
  const keepAlive = opts.keepAliveSec ?? 30
  const hasUser = Boolean(opts.username && opts.username.length > 0)
  const hasPass = hasUser && Boolean(opts.password && opts.password.length > 0)

  let connectFlags = 0x02 // Clean Session
  if (hasUser) connectFlags |= 0x80
  if (hasPass) connectFlags |= 0x40

  const varHeader = new Uint8Array([
    0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, // "MQTT"
    0x04, // Protocol Level 4 (3.1.1)
    connectFlags,
    (keepAlive >> 8) & 0xff,
    keepAlive & 0xff,
  ])

  const payloadParts: Uint8Array[] = [encodeUtf8Field(opts.clientId)]
  if (hasUser && opts.username) payloadParts.push(encodeUtf8Field(opts.username))
  if (hasPass && opts.password) payloadParts.push(encodeUtf8Field(opts.password))

  const body = concatBytes([varHeader, ...payloadParts])
  const header = new Uint8Array([0x10, ...encodeRemainingLength(body.length)])
  return concatBytes([header, body])
}

export function encodeSubscribePacket(packetId: number, topics: string[]): Uint8Array<ArrayBuffer> {
  const varHeader = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff])
  const topicParts = topics.map((t) => concatBytes([encodeUtf8Field(t), new Uint8Array([0x00])]))
  const body = concatBytes([varHeader, ...topicParts])
  const header = new Uint8Array([0x82, ...encodeRemainingLength(body.length)])
  return concatBytes([header, body])
}

export function encodePublishPacket(topic: string, message: string): Uint8Array<ArrayBuffer> {
  const topicBytes = encodeUtf8Field(topic)
  const msgBytes = encoder.encode(message)
  const body = concatBytes([topicBytes, msgBytes])
  const header = new Uint8Array([0x30, ...encodeRemainingLength(body.length)])
  return concatBytes([header, body])
}

export function encodePingreqPacket(): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new ArrayBuffer(2)).map((_, i) => (i === 0 ? 0xc0 : 0x00))
}

export function encodeDisconnectPacket(): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new ArrayBuffer(2)).map((_, i) => (i === 0 ? 0xe0 : 0x00))
}

export function decodeMqttPackets(buffer: Uint8Array): {
  packets: MqttPacket[]
  remaining: Uint8Array
} {
  const packets: MqttPacket[] = []
  let offset = 0

  while (offset + 2 <= buffer.length) {
    const firstByte = buffer[offset]
    const packetType = firstByte >> 4

    // Decode variable-length Remaining Length
    let multiplier = 1
    let remLen = 0
    let idx = offset + 1
    let incomplete = false

    while (true) {
      if (idx >= buffer.length) {
        incomplete = true
        break
      }
      const encodedByte = buffer[idx++]
      remLen += (encodedByte & 0x7f) * multiplier
      multiplier *= 128
      if ((encodedByte & 0x80) === 0) break
      if (multiplier > 128 * 128 * 128) {
        throw new Error('Gói MQTT không hợp lệ (remaining length quá lớn).')
      }
    }

    if (incomplete || idx + remLen > buffer.length) {
      break
    }

    const bodyStart = idx
    const bodyEnd = idx + remLen

    if (packetType === 2 && remLen >= 2) {
      packets.push({ type: 'CONNACK', returnCode: buffer[bodyStart + 1] })
    } else if (packetType === 3 && remLen >= 2) {
      const qos = (firstByte >> 1) & 0x03
      const topicLen = (buffer[bodyStart] << 8) | buffer[bodyStart + 1]
      const topicStart = bodyStart + 2
      const topicEnd = topicStart + topicLen
      if (topicEnd <= bodyEnd) {
        const topic = decoder.decode(buffer.subarray(topicStart, topicEnd))
        const payloadStart = qos > 0 ? topicEnd + 2 : topicEnd
        const payload =
          payloadStart <= bodyEnd ? decoder.decode(buffer.subarray(payloadStart, bodyEnd)) : ''
        packets.push({ type: 'PUBLISH', topic, payload })
      }
    } else if (packetType === 9 && remLen >= 2) {
      const packetId = (buffer[bodyStart] << 8) | buffer[bodyStart + 1]
      packets.push({ type: 'SUBACK', packetId })
    } else if (packetType === 13) {
      packets.push({ type: 'PINGRESP' })
    }

    offset = bodyEnd
  }

  return { packets, remaining: buffer.slice(offset) }
}

// ================= BROWSER MQTT-OVER-WSS CLIENT =================
export interface MqttClientCallbacks {
  onBrokerConnected: () => void
  onDeviceStatus: (status: IotDeviceStatus) => void
  onDeviceOnlineChange: (online: boolean) => void
  onError: (message: string) => void
  onClose: () => void
}

export class Esp32MqttClient {
  private ws: WebSocket | null = null
  private pingTimer: number | null = null
  private rxBuffer: Uint8Array = new Uint8Array(0)
  private nextPacketId = 1
  private closedByUser = false
  private readonly brokerUrl: string
  private readonly topics: MqttTopics
  private readonly pin: string
  private readonly username?: string
  private readonly password?: string
  private readonly callbacks: MqttClientCallbacks

  constructor(config: MqttConnectionConfig, callbacks: MqttClientCallbacks) {
    this.brokerUrl = normalizeBrokerUrl(config.brokerUrl)
    this.topics = getMqttTopics(config.deviceId)
    this.pin = config.devicePin
    this.username = config.username
    this.password = config.password
    this.callbacks = callbacks
  }

  connect(): void {
    this.closedByUser = false
    const clientId = `pduav-web-${Math.random().toString(16).slice(2, 10)}`
    const ws = new WebSocket(this.brokerUrl, 'mqtt')
    ws.binaryType = 'arraybuffer'
    this.ws = ws

    ws.onopen = () => {
      const pkt = encodeConnectPacket({
        clientId,
        keepAliveSec: 30,
        username: this.username,
        password: this.password,
      })
      ws.send(pkt)
    }

    ws.onmessage = (event) => {
      if (!(event.data instanceof ArrayBuffer)) return
      const incoming = new Uint8Array(event.data)
      this.rxBuffer = concatBytes([this.rxBuffer, incoming])

      try {
        const { packets, remaining } = decodeMqttPackets(this.rxBuffer)
        this.rxBuffer = remaining

        for (const pkt of packets) {
          if (pkt.type === 'CONNACK') {
            if (pkt.returnCode !== 0) {
              this.callbacks.onError(`MQTT Broker từ chối kết nối (mã lỗi ${pkt.returnCode}).`)
              this.disconnect()
              return
            }
            const subId = this.nextPacketId++
            ws.send(encodeSubscribePacket(subId, [this.topics.status, this.topics.lwt]))
            this.startKeepAlive()
            this.callbacks.onBrokerConnected()
          } else if (pkt.type === 'PUBLISH') {
            if (pkt.topic === this.topics.lwt) {
              this.callbacks.onDeviceOnlineChange(pkt.payload.trim().toLowerCase() === 'online')
            } else if (pkt.topic === this.topics.status) {
              try {
                const parsedJson = JSON.parse(pkt.payload) as unknown
                const status = parseIotStatusPayload(parsedJson)
                this.callbacks.onDeviceOnlineChange(true)
                this.callbacks.onDeviceStatus(status)
              } catch {
                // Ignore malformed status frame
              }
            }
          }
        }
      } catch (err) {
        this.callbacks.onError(err instanceof Error ? err.message : 'Lỗi giải mã gói tin MQTT.')
      }
    }

    ws.onerror = () => {
      if (!this.closedByUser) {
        this.callbacks.onError(
          'Không kết nối được MQTT Broker. Kiểm tra kết nối Internet hoặc URL Broker.',
        )
      }
    }

    ws.onclose = () => {
      this.stopKeepAlive()
      this.ws = null
      this.callbacks.onClose()
    }
  }

  publishControl(payload: IotControlPayload): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Chưa kết nối tới MQTT Broker.')
    }
    const msg = buildMqttControlMessage(payload, this.pin)
    this.ws.send(encodePublishPacket(this.topics.cmd, msg))
  }

  publishRtcSync(payload: IotRtcPayload): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Chưa kết nối tới MQTT Broker.')
    }
    const msg = buildMqttRtcMessage(payload, this.pin)
    this.ws.send(encodePublishPacket(this.topics.rtc, msg))
  }

  disconnect(): void {
    this.closedByUser = true
    this.stopKeepAlive()
    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(encodeDisconnectPacket())
        }
        this.ws.close()
      } catch {
        // Ignore close errors
      }
      this.ws = null
    }
  }

  private startKeepAlive(): void {
    this.stopKeepAlive()
    this.pingTimer = window.setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(encodePingreqPacket())
      }
    }, 25000)
  }

  private stopKeepAlive(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer)
      this.pingTimer = null
    }
  }
}
