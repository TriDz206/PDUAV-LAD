import * as THREE from 'three'
import type { HardwareProfile } from '../types/lab'
import { assetUrl } from '../utils/assetUrl'

export type View3DMode = 'assembly' | 'component' | 'pcb' | 'render' | 'exploded'

export type ComponentTarget =
  | 'stack_esp32_b03'
  | 'vietduino_esp32'
  | 'mke_b03'
  | 'bh1750'
  | 'mke_s02'
  | 'mke_m09'
  | 'lcd2004'
  | 'keypad4x4'
  | 'mke_m01'
  | 'mke_m05'

export interface DynamicRefs {
  esp32Group?: THREE.Group
  b03Group?: THREE.Group
  peripherals: Array<{
    group: THREE.Group
    basePos: THREE.Vector3
    explodeOffset: THREE.Vector3
  }>
  wiresGroup?: THREE.Group
  led1Mat?: THREE.MeshStandardMaterial
  led2Mat?: THREE.MeshStandardMaterial
  relay1IndMat?: THREE.MeshStandardMaterial
  relay2IndMat?: THREE.MeshStandardMaterial
  lcdTex?: THREE.CanvasTexture
  lcdCanvas?: HTMLCanvasElement
}

function makeSilkscreenTexture(
  w: number,
  h: number,
  bg: string,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, w, h)
  draw(ctx, w, h)
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}

function createBoardMesh(
  bw: number,
  bd: number,
  bh: number,
  edgeColor: string,
  topTex: THREE.Texture,
  botTex?: THREE.Texture,
): THREE.Mesh {
  const edgeMat = new THREE.MeshStandardMaterial({ color: edgeColor, roughness: 0.65 })
  const topMat = new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.52, metalness: 0.05 })
  const botMat = botTex
    ? new THREE.MeshStandardMaterial({ map: botTex, roughness: 0.58, metalness: 0.05 })
    : edgeMat
  return new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), [
    edgeMat,
    edgeMat,
    topMat,
    botMat,
    edgeMat,
    edgeMat,
  ])
}

function addPinsRow(
  group: THREE.Group,
  count: number,
  startX: number,
  stepX: number,
  y: number,
  z: number,
  color: string,
  height = 0.28,
) {
  const geo = new THREE.CylinderGeometry(0.028, 0.028, height, 8)
  const mat = new THREE.MeshStandardMaterial({ color, metalness: 0.75, roughness: 0.25 })
  for (let i = 0; i < count; i++) {
    const m = new THREE.Mesh(geo, mat)
    m.position.set(startX + i * stepX, y, z)
    group.add(m)
  }
}

export function buildVietduinoEsp32(): THREE.Group {
  const g = new THREE.Group()
  const topTex = makeSilkscreenTexture(512, 384, '#156034', (ctx, w, h) => {
    // Copper traces subtlety
    ctx.strokeStyle = '#1b7a42'
    ctx.lineWidth = 2
    for (let i = 0; i < 16; i++) {
      ctx.beginPath()
      ctx.moveTo(150, 30 + i * 20)
      ctx.lineTo(420, 30 + i * 20)
      ctx.stroke()
    }
    // White silkscreen branding
    ctx.fillStyle = '#f8fafc'
    ctx.font = 'bold 26px sans-serif'
    ctx.fillText('VIETDUINO', 200, 175)
    ctx.font = 'bold 16px sans-serif'
    ctx.fillText('ESP32-WROOM-32E', 200, 200)
    ctx.font = '12px monospace'
    ctx.fillText('SCL SDA IO0 GND IO18..IO3', 130, 44)
    ctx.fillText('3V3 5V RST GND VIN | IO35..IO15', 110, h - 32)
    // Gold mounting holes
    for (const [hx, hy] of [
      [28, 28],
      [w - 28, 28],
      [28, h - 28],
      [w - 28, h - 28],
    ]) {
      ctx.fillStyle = '#eab308'
      ctx.beginPath()
      ctx.arc(hx, hy, 11, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#0f172a'
      ctx.beginPath()
      ctx.arc(hx, hy, 6, 0, Math.PI * 2)
      ctx.fill()
    }
  })

  const botTex = makeSilkscreenTexture(512, 384, '#14532d', (ctx, _w, h) => {
    ctx.fillStyle = '#e2e8f0'
    ctx.font = 'bold 14px monospace'
    ctx.fillText('The I/O pins are 3.3VDC tolerant!', 130, 42)
    ctx.fillText('SDA=IO21  SCL=IO22', 28, 60)
    ctx.font = 'bold 24px sans-serif'
    ctx.fillText('MakerEDU · VIETDUINO ESP32', 85, h / 2)
    ctx.font = '12px monospace'
    ctx.fillText('A0-IO35 A1-IO34 A2-IO33 A3-IO32 A4-IO4 A5-IO15', 60, h - 32)
    ctx.fillStyle = '#eab308'
    for (let i = 0; i < 16; i++) {
      ctx.beginPath()
      ctx.arc(135 + i * 21, 22, 4, 0, Math.PI * 2)
      ctx.fill()
    }
  })

  g.add(createBoardMesh(4.2, 3.2, 0.14, '#14532d', topTex, botTex))

  // USB-C port
  const usbc = new THREE.Mesh(
    new THREE.BoxGeometry(0.62, 0.2, 0.54),
    new THREE.MeshStandardMaterial({ color: '#cbd5e1', metalness: 0.78, roughness: 0.25 }),
  )
  usbc.position.set(-1.82, 0.17, -0.78)
  g.add(usbc)

  // Barrel DC Jack (6-24VDC)
  const dc = new THREE.Mesh(
    new THREE.BoxGeometry(0.86, 0.54, 0.62),
    new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.55 }),
  )
  dc.position.set(-1.72, 0.34, 0.92)
  g.add(dc)

  // 470 Buck Inductor + 2 Capacitors
  const ind = new THREE.Mesh(
    new THREE.BoxGeometry(0.46, 0.28, 0.46),
    new THREE.MeshStandardMaterial({ color: '#64748b', roughness: 0.45 }),
  )
  ind.position.set(-1.05, 0.21, 0.65)
  g.add(ind)

  const capGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.34, 18)
  const capMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', metalness: 0.65, roughness: 0.3 })
  for (const zc of [0.25, 1.02]) {
    const c = new THREE.Mesh(capGeo, capMat)
    c.position.set(-0.55, 0.24, zc)
    g.add(c)
  }

  // CH340 USB-UART IC
  const ch340 = new THREE.Mesh(
    new THREE.BoxGeometry(0.55, 0.1, 0.28),
    new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.4 }),
  )
  ch340.position.set(-0.65, 0.12, -0.75)
  g.add(ch340)

  // Reset Button
  const rstBase = new THREE.Mesh(
    new THREE.BoxGeometry(0.26, 0.12, 0.26),
    new THREE.MeshStandardMaterial({ color: '#cbd5e1' }),
  )
  rstBase.position.set(-1.7, 0.13, -1.28)
  g.add(rstBase)

  // ESP-WROOM-32E Module (Metal shield + black PCB antenna)
  const rfShield = new THREE.Mesh(
    new THREE.BoxGeometry(1.15, 0.2, 1.05),
    new THREE.MeshStandardMaterial({ color: '#94a3b8', metalness: 0.72, roughness: 0.28 }),
  )
  rfShield.position.set(0.95, 0.17, 0.55)
  g.add(rfShield)

  const rfAnt = new THREE.Mesh(
    new THREE.BoxGeometry(0.42, 0.08, 1.05),
    new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.7 }),
  )
  rfAnt.position.set(1.72, 0.11, 0.55)
  g.add(rfAnt)

  // Female pin headers (Arduino layout)
  const hdrMat = new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.5 })
  for (const [hx, hw, hz] of [
    [-0.25, 1.55, -1.42],
    [1.15, 1.15, -1.42],
    [-0.35, 1.25, 1.42],
    [1.1, 1.0, 1.42],
  ] as const) {
    const hdr = new THREE.Mesh(new THREE.BoxGeometry(hw, 0.44, 0.18), hdrMat)
    hdr.position.set(hx, 0.29, hz)
    g.add(hdr)
  }

  return g
}

export function buildMkeB03Shield(): THREE.Group {
  const g = new THREE.Group()
  const topTex = makeSilkscreenTexture(512, 384, '#166b38', (ctx, w, h) => {
    ctx.fillStyle = '#f8fafc'
    ctx.font = 'bold 20px sans-serif'
    ctx.fillText('VIETDUINO IO SHIELD', 165, 90)
    ctx.font = '13px monospace'
    ctx.fillText('VNEHC.COM/B0003', 195, 112)
    // AR | ES | E3 pin mapping box
    ctx.strokeStyle = '#f8fafc'
    ctx.lineWidth = 2
    ctx.strokeRect(195, 155, 115, 76)
    ctx.font = '11px monospace'
    ctx.fillText('AR | ES | E3', 208, 175)
    ctx.fillText('A0=35  A1=34', 208, 195)
    ctx.fillText('D2=16  D3=17', 208, 215)
    ctx.fillText('I2C (SDA21/SCL22)', 85, 255)
    ctx.fillText('DIGITAL', 330, 260)
    ctx.fillText('ADC', 150, h - 38)
    ctx.fillStyle = '#eab308'
    for (const [hx, hy] of [
      [28, 28],
      [w - 28, 28],
      [28, h - 28],
      [w - 28, h - 28],
    ]) {
      ctx.beginPath()
      ctx.arc(hx, hy, 10, 0, Math.PI * 2)
      ctx.fill()
    }
  })

  const botTex = makeSilkscreenTexture(512, 384, '#14532d', (ctx, w, h) => {
    ctx.fillStyle = '#e2e8f0'
    ctx.font = 'bold 20px sans-serif'
    ctx.fillText('MakerEDU · MKE-B03', 135, h / 2)
    ctx.fillStyle = '#cbd5e1'
    for (let x = 140; x < w - 80; x += 22) {
      for (let y = 110; y < h - 90; y += 22) {
        ctx.beginPath()
        ctx.arc(x, y, 3, 0, Math.PI * 2)
        ctx.fill()
      }
    }
  })

  g.add(createBoardMesh(4.2, 3.2, 0.14, '#15803d', topTex, botTex))

  // Green EX-5V Terminal Block
  const term = new THREE.Mesh(
    new THREE.BoxGeometry(0.62, 0.48, 0.72),
    new THREE.MeshStandardMaterial({ color: '#22c55e', roughness: 0.45 }),
  )
  term.position.set(-1.72, 0.31, -0.72)
  g.add(term)

  // Reset button
  const rst = new THREE.Mesh(
    new THREE.BoxGeometry(0.3, 0.18, 0.3),
    new THREE.MeshStandardMaterial({ color: '#1e293b' }),
  )
  rst.position.set(-1.68, 0.16, -1.28)
  g.add(rst)

  // Yellow JP1 Jumper (5V)
  const jp1 = new THREE.Mesh(
    new THREE.BoxGeometry(0.22, 0.32, 0.18),
    new THREE.MeshStandardMaterial({ color: '#facc15' }),
  )
  jp1.position.set(-1.12, 0.23, -0.2)
  g.add(jp1)

  // 3 Red power header blocks (VIN, EX-5V, 3V3)
  const redMat = new THREE.MeshStandardMaterial({ color: '#dc2626' })
  for (const zPos of [-0.55, 0.08, 0.72]) {
    const blk = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.14, 0.42), redMat)
    blk.position.set(-1.12, 0.14, zPos)
    g.add(blk)
    addPinsRow(g, 3, -1.2, 0.08, 0.24, zPos - 0.08, '#cbd5e1', 0.22)
    addPinsRow(g, 3, -1.2, 0.08, 0.24, zPos + 0.08, '#cbd5e1', 0.22)
  }

  // Colored I2C / ADC / DIGITAL headers
  const blkMat = new THREE.MeshStandardMaterial({ color: '#111827' })
  const yelMat = new THREE.MeshStandardMaterial({ color: '#eab308' })
  const grnMat = new THREE.MeshStandardMaterial({ color: '#22c55e' })

  // I2C 4-row block
  for (const [ox, mat] of [
    [-0.55, blkMat],
    [-0.4, redMat],
    [-0.25, yelMat],
    [-0.1, grnMat],
  ] as const) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.13, 1.05), mat)
    bar.position.set(ox, 0.13, -0.2)
    g.add(bar)
  }
  // Digital 3-row blocks
  for (const [ox, mat] of [
    [0.55, blkMat],
    [0.7, redMat],
    [0.85, yelMat],
  ] as const) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.13, 2.05), mat)
    bar.position.set(ox, 0.13, 0.0)
    g.add(bar)
  }
  // ADC 3-row block
  for (const [ox, mat] of [
    [-0.55, blkMat],
    [-0.4, redMat],
    [-0.25, yelMat],
  ] as const) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.13, 0.92), mat)
    bar.position.set(ox, 0.13, 0.8)
    g.add(bar)
  }

  // Downward stacking pins into Vietduino ESP32
  addPinsRow(g, 14, -1.0, 0.18, -0.22, -1.42, '#eab308', 0.42)
  addPinsRow(g, 12, -0.9, 0.18, -0.22, 1.42, '#eab308', 0.42)

  return g
}

export function buildBh1750(): THREE.Group {
  const g = new THREE.Group()
  const topTex = makeSilkscreenTexture(256, 300, '#1d4ed8', (ctx) => {
    ctx.fillStyle = '#f8fafc'
    ctx.font = 'bold 28px sans-serif'
    ctx.fillText('BH1750', 68, 175)
    ctx.font = '15px monospace'
    ctx.fillText('VCC GND SCL SDA ADDR', 26, 268)
  })
  const botTex = makeSilkscreenTexture(256, 300, '#1e3a8a', (ctx) => {
    ctx.fillStyle = '#e2e8f0'
    ctx.font = 'bold 26px sans-serif'
    ctx.fillText('GY-302', 74, 155)
  })
  g.add(createBoardMesh(1.05, 1.25, 0.1, '#1e40af', topTex, botTex))

  // Optical IC sensor window
  const ic = new THREE.Mesh(
    new THREE.BoxGeometry(0.28, 0.08, 0.22),
    new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.25 }),
  )
  ic.position.set(0, 0.09, -0.15)
  g.add(ic)

  addPinsRow(g, 5, -0.34, 0.17, 0.12, 0.5, '#cbd5e1', 0.25)
  return g
}

export function buildMkeS02(): THREE.Group {
  const g = new THREE.Group()
  const topTex = makeSilkscreenTexture(256, 320, '#15803d', (ctx) => {
    ctx.fillStyle = '#f8fafc'
    ctx.font = 'bold 22px sans-serif'
    ctx.fillText('MKE-S02', 74, 52)
    ctx.font = '16px monospace'
    ctx.fillText('LDR LIGHT  S + -', 42, 290)
  })
  g.add(createBoardMesh(1.1, 1.45, 0.12, '#166534', topTex))

  // LDR ceramic disk with amber face
  const ldr = new THREE.Mesh(
    new THREE.CylinderGeometry(0.26, 0.26, 0.1, 20),
    new THREE.MeshStandardMaterial({ color: '#d97706', roughness: 0.35 }),
  )
  ldr.position.set(0, 0.12, -0.25)
  g.add(ldr)

  const xh = new THREE.Mesh(
    new THREE.BoxGeometry(0.55, 0.24, 0.3),
    new THREE.MeshStandardMaterial({ color: '#f8fafc' }),
  )
  xh.position.set(0, 0.18, 0.5)
  g.add(xh)
  return g
}

export function buildMkeM09Rtc(): THREE.Group {
  const g = new THREE.Group()
  const topTex = makeSilkscreenTexture(300, 260, '#15803d', (ctx) => {
    ctx.fillStyle = '#f8fafc'
    ctx.font = 'bold 22px sans-serif'
    ctx.fillText('RTC DS1307', 82, 42)
    ctx.fillText('I2C', 32, 235)
    ctx.font = '14px monospace'
    ctx.fillText('MakerEDU M0009', 84, 235)
  })
  const botTex = makeSilkscreenTexture(300, 260, '#14532d', (ctx) => {
    ctx.fillStyle = '#f8fafc'
    ctx.font = 'bold 16px monospace'
    ctx.fillText('ID: VNEHC.COM/M0009', 48, 35)
    ctx.fillText('GND  5V  SDA  SCL', 68, 232)
  })
  g.add(createBoardMesh(1.45, 1.3, 0.12, '#166534', topTex, botTex))

  const ds1307 = new THREE.Mesh(
    new THREE.BoxGeometry(0.36, 0.09, 0.28),
    new THREE.MeshStandardMaterial({ color: '#0f172a' }),
  )
  ds1307.position.set(-0.08, 0.1, -0.05)
  g.add(ds1307)

  const xh = new THREE.Mesh(
    new THREE.BoxGeometry(0.68, 0.25, 0.32),
    new THREE.MeshStandardMaterial({ color: '#f8fafc' }),
  )
  xh.position.set(0, 0.18, 0.45)
  g.add(xh)

  // CR2032 Coin cell underneath
  const cr2032 = new THREE.Mesh(
    new THREE.CylinderGeometry(0.42, 0.42, 0.14, 24),
    new THREE.MeshStandardMaterial({ color: '#cbd5e1', metalness: 0.72, roughness: 0.25 }),
  )
  cr2032.position.set(0, -0.13, -0.05)
  g.add(cr2032)

  return g
}

export function buildLcd2004(refs: DynamicRefs): THREE.Group {
  const g = new THREE.Group()
  const pcbTex = makeSilkscreenTexture(512, 290, '#166534', (ctx) => {
    ctx.fillStyle = '#f8fafc'
    ctx.font = 'bold 16px monospace'
    ctx.fillText('2004A-V3.0   VSS VDD V0 RS RW E D0..D7 A K', 34, 30)
  })
  g.add(createBoardMesh(4.4, 2.55, 0.14, '#14532d', pcbTex, pcbTex))

  const bezel = new THREE.Mesh(
    new THREE.BoxGeometry(4.15, 0.42, 1.85),
    new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.45 }),
  )
  bezel.position.set(0, 0.28, 0.08)
  g.add(bezel)

  // Dynamic 20x4 screen canvas
  const lcdCanvas = document.createElement('canvas')
  lcdCanvas.width = 512
  lcdCanvas.height = 192
  const lcdTex = new THREE.CanvasTexture(lcdCanvas)
  lcdTex.colorSpace = THREE.SRGBColorSpace
  refs.lcdCanvas = lcdCanvas
  refs.lcdTex = lcdTex

  const screen = new THREE.Mesh(
    new THREE.PlaneGeometry(3.55, 1.35),
    new THREE.MeshStandardMaterial({
      map: lcdTex,
      emissive: '#3f6212',
      emissiveIntensity: 0.22,
      roughness: 0.3,
    }),
  )
  screen.rotation.x = -Math.PI / 2
  screen.position.set(0, 0.495, 0.08)
  g.add(screen)

  // PCF8574T I2C Backpack on back
  const i2cBack = new THREE.Mesh(
    new THREE.BoxGeometry(1.75, 0.12, 0.85),
    new THREE.MeshStandardMaterial({ color: '#0f172a' }),
  )
  i2cBack.position.set(-0.9, -0.24, -0.5)
  g.add(i2cBack)

  const pot = new THREE.Mesh(
    new THREE.BoxGeometry(0.32, 0.16, 0.32),
    new THREE.MeshStandardMaterial({ color: '#2563eb' }),
  )
  pot.position.set(-1.35, -0.34, -0.5)
  g.add(pot)

  return g
}

export function buildKeypad4x4(): THREE.Group {
  const g = new THREE.Group()
  const baseTex = makeSilkscreenTexture(256, 280, '#1e293b', (ctx) => {
    ctx.fillStyle = '#cbd5e1'
    ctx.font = '12px monospace'
    ctx.fillText('R1 R2 R3 R4 C1 C2 C3 C4', 34, 266)
  })
  const backTex = makeSilkscreenTexture(256, 280, '#a16207', (ctx) => {
    ctx.fillStyle = '#451a03'
    ctx.font = 'bold 24px sans-serif'
    ctx.fillText('KB 4x4', 86, 145)
  })
  g.add(createBoardMesh(2.75, 2.95, 0.14, '#1e293b', baseTex, backTex))

  const labels = [
    ['1', '2', '3', 'A'],
    ['4', '5', '6', 'B'],
    ['7', '8', '9', 'C'],
    ['*', '0', '#', 'D'],
  ]

  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      const capTex = makeSilkscreenTexture(64, 64, '#0f172a', (ctx) => {
        ctx.strokeStyle = '#334155'
        ctx.lineWidth = 4
        ctx.strokeRect(2, 2, 60, 60)
        ctx.fillStyle = '#f8fafc'
        ctx.font = 'bold 34px sans-serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(labels[r][c], 32, 34)
      })
      const cap = createBoardMesh(0.48, 0.48, 0.22, '#1e293b', capTex)
      cap.position.set(-0.88 + c * 0.58, 0.18, -0.98 + r * 0.58)
      g.add(cap)
    }
  }

  return g
}

export function buildMkeM01Led(
  refs: DynamicRefs,
  slot: 1 | 2,
): THREE.Group {
  const g = new THREE.Group()
  const topTex = makeSilkscreenTexture(240, 320, '#15803d', (ctx) => {
    ctx.fillStyle = '#f8fafc'
    ctx.font = 'bold 20px sans-serif'
    ctx.fillText('1-LED M01', 64, 42)
    ctx.font = '18px monospace'
    ctx.fillText('S   +   -', 62, 245)
  })
  const botTex = makeSilkscreenTexture(240, 320, '#14532d', (ctx) => {
    ctx.fillStyle = '#f8fafc'
    ctx.font = 'bold 14px monospace'
    ctx.fillText('ID: VNEHC.COM/M0001', 26, 36)
  })
  g.add(createBoardMesh(1.15, 1.65, 0.12, '#166534', topTex, botTex))

  const ledMat = new THREE.MeshStandardMaterial({
    color: '#a16207',
    emissive: '#facc15',
    emissiveIntensity: 0,
    roughness: 0.22,
  })
  if (slot === 1) refs.led1Mat = ledMat
  else refs.led2Mat = ledMat

  const dome = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.3, 0.42, 20), ledMat)
  dome.position.set(0, 0.27, -0.32)
  g.add(dome)
  const cap = new THREE.Mesh(new THREE.SphereGeometry(0.28, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), ledMat)
  cap.position.set(0, 0.48, -0.32)
  g.add(cap)

  const xh = new THREE.Mesh(
    new THREE.BoxGeometry(0.55, 0.24, 0.3),
    new THREE.MeshStandardMaterial({ color: '#f8fafc' }),
  )
  xh.position.set(0, 0.18, 0.56)
  g.add(xh)

  return g
}

export function buildMkeM05Relay(
  refs: DynamicRefs,
  slot: 1 | 2,
): THREE.Group {
  const g = new THREE.Group()
  const topTex = makeSilkscreenTexture(240, 400, '#15803d', (ctx) => {
    ctx.fillStyle = '#f8fafc'
    ctx.font = 'bold 18px sans-serif'
    ctx.fillText('NC  COM  NO', 45, 34)
    ctx.fillText('1 RELAY M05', 56, 300)
    ctx.font = '16px monospace'
    ctx.fillText('S   +   -', 68, 336)
  })
  const botTex = makeSilkscreenTexture(240, 400, '#14532d', (ctx) => {
    ctx.fillStyle = '#f8fafc'
    ctx.font = 'bold 14px monospace'
    ctx.fillText('ID: VNEHC.COM/M0005', 26, 36)
    ctx.fillText('HIGH VOLTAGE 250VAC', 26, 175)
  })
  g.add(createBoardMesh(1.3, 2.35, 0.12, '#166534', topTex, botTex))

  // Blue Songle Relay cube with label
  const relayTop = makeSilkscreenTexture(256, 256, '#0284c7', (ctx) => {
    ctx.fillStyle = '#f8fafc'
    ctx.font = 'bold 26px sans-serif'
    ctx.fillText('SONGLE', 62, 54)
    ctx.font = '18px monospace'
    ctx.fillText('10A 250VAC', 54, 118)
    ctx.fillText('10A 30VDC', 60, 148)
    ctx.fillText('SRD-05VDC-SL-C', 32, 198)
  })
  const cube = createBoardMesh(0.95, 1.05, 0.84, '#0284c7', relayTop)
  cube.position.set(0, 0.48, -0.1)
  g.add(cube)

  // Green 3-way AC terminal (NC / COM / NO)
  const dom = new THREE.Mesh(
    new THREE.BoxGeometry(0.95, 0.52, 0.48),
    new THREE.MeshStandardMaterial({ color: '#22c55e', roughness: 0.45 }),
  )
  dom.position.set(0, 0.32, -0.9)
  g.add(dom)

  // Status indicator LED on relay board
  const indMat = new THREE.MeshStandardMaterial({
    color: '#991b1b',
    emissive: '#ef4444',
    emissiveIntensity: 0,
  })
  if (slot === 1) refs.relay1IndMat = indMat
  else refs.relay2IndMat = indMat

  const ind = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.08, 0.1), indMat)
  ind.position.set(-0.28, 0.1, 0.65)
  g.add(ind)

  const xh = new THREE.Mesh(
    new THREE.BoxGeometry(0.55, 0.24, 0.3),
    new THREE.MeshStandardMaterial({ color: '#f8fafc' }),
  )
  xh.position.set(0, 0.18, 0.92)
  g.add(xh)

  return g
}

export function buildPhotoExtrudedBoard(
  frontUrl: string,
  backUrl: string | undefined,
  bw: number,
  bd: number,
  bh: number,
  edgeColor: string,
  onTextureReady?: () => void,
): THREE.Group {
  const g = new THREE.Group()
  const loader = new THREE.TextureLoader()

  const loadTex = (url: string) => {
    const tex = loader.load(url, () => onTextureReady?.())
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 8
    return tex
  }

  const edgeMat = new THREE.MeshStandardMaterial({
    color: edgeColor,
    roughness: 0.48,
    metalness: 0.15,
  })
  const topMat = new THREE.MeshStandardMaterial({
    map: loadTex(frontUrl),
    roughness: 0.42,
    metalness: 0.08,
  })
  const botMat = backUrl
    ? new THREE.MeshStandardMaterial({
        map: loadTex(backUrl),
        roughness: 0.48,
        metalness: 0.08,
      })
    : edgeMat

  // Main 3D FR-4 slab with real front & back hardware photography mapped onto top & bottom faces
  const slab = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), [
    edgeMat,
    edgeMat,
    topMat,
    botMat,
    edgeMat,
    edgeMat,
  ])
  slab.position.y = bh / 2
  g.add(slab)

  // Gold ENIG corner mounting rings + drill holes for authentic Altium 3D look
  const ringGeo = new THREE.RingGeometry(0.08, 0.15, 20)
  const ringMat = new THREE.MeshStandardMaterial({
    color: '#d4a843',
    metalness: 0.85,
    roughness: 0.25,
    side: THREE.DoubleSide,
  })
  const holeGeo = new THREE.CylinderGeometry(0.075, 0.075, bh + 0.012, 16)
  const holeMat = new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.9 })
  const ox = bw / 2 - 0.24
  const oz = bd / 2 - 0.24
  for (const [hx, hz] of [
    [-ox, -oz],
    [ox, -oz],
    [-ox, oz],
    [ox, oz],
  ]) {
    const ring = new THREE.Mesh(ringGeo, ringMat)
    ring.rotation.x = -Math.PI / 2
    ring.position.set(hx, bh + 0.004, hz)
    g.add(ring)
    const hole = new THREE.Mesh(holeGeo, holeMat)
    hole.position.set(hx, bh / 2, hz)
    g.add(hole)
  }

  return g
}

function buildAltiumCarrierPcb(): THREE.Group {
  const g = new THREE.Group()
  const bw = 12.6
  const bd = 8.8
  const bh = 0.16

  // World (x, z) -> Canvas (u, v) mapping helper
  const cw = 2048
  const ch = 1430
  const toU = (x: number) => ((x + bw / 2) / bw) * cw
  const toV = (z: number) => ((z + bd / 2) / bd) * ch

  const topTex = makeSilkscreenTexture(cw, ch, '#14335c', (ctx, w, h) => {
    // Subtle copper ground-pour grid
    ctx.strokeStyle = 'rgba(38, 86, 146, 0.35)'
    ctx.lineWidth = 1
    for (let x = 24; x < w; x += 32) {
      ctx.beginPath()
      ctx.moveTo(x, 18)
      ctx.lineTo(x, h - 18)
      ctx.stroke()
    }
    for (let y = 24; y < h; y += 32) {
      ctx.beginPath()
      ctx.moveTo(18, y)
      ctx.lineTo(w - 18, y)
      ctx.stroke()
    }

    // Board edge gold keepout frame
    ctx.strokeStyle = '#d4a843'
    ctx.lineWidth = 5
    ctx.strokeRect(18, 18, w - 36, h - 36)

    const drawTrace = (pts: Array<[number, number]>, width: number, color = '#2f6ea8') => {
      ctx.strokeStyle = color
      ctx.lineWidth = width
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.beginPath()
      pts.forEach(([px, pz], idx) => {
        if (idx === 0) ctx.moveTo(toU(px), toV(pz))
        else ctx.lineTo(toU(px), toV(pz))
      })
      ctx.stroke()
    }

    const drawVia = (px: number, pz: number, r = 9) => {
      const u = toU(px)
      const v = toV(pz)
      ctx.fillStyle = '#d9a941'
      ctx.beginPath()
      ctx.arc(u, v, r, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#0c1b30'
      ctx.beginPath()
      ctx.arc(u, v, r * 0.45, 0, Math.PI * 2)
      ctx.fill()
    }

    const drawCourtyard = (
      cx: number,
      cz: number,
      mw: number,
      md: number,
      label: string,
      sub: string,
    ) => {
      const u = toU(cx - mw / 2)
      const v = toV(cz - md / 2)
      const pw = (mw / bw) * w
      const ph = (md / bd) * h
      ctx.fillStyle = 'rgba(12, 32, 58, 0.55)'
      ctx.fillRect(u, v, pw, ph)
      ctx.strokeStyle = '#e2ecf5'
      ctx.lineWidth = 3
      ctx.strokeRect(u, v, pw, ph)
      ctx.fillStyle = '#f8fafc'
      ctx.font = 'bold 24px monospace'
      ctx.fillText(label, u + 10, v - 10)
      ctx.fillStyle = '#93c5fd'
      ctx.font = '600 18px monospace'
      ctx.fillText(sub, u + 10, v + ph + 22)
    }

    // --- 45° Altium-style Copper Traces ---
    // 1. Power +5V wide bus (top-left J1 -> U3 RTC -> U2 LCD -> U1 ESP32 -> K1 Relay)
    drawTrace(
      [
        [-5.6, -3.7],
        [-4.6, -3.7],
        [-4.6, -2.5],
      ],
      12,
      '#3a82c4',
    )
    drawTrace(
      [
        [-4.6, -3.7],
        [-0.8, -3.7],
        [-0.8, -2.9],
      ],
      12,
      '#3a82c4',
    )
    drawTrace(
      [
        [-2.7, -3.7],
        [-2.7, -1.3],
        [-2.1, -0.7],
        [-2.1, 0.2],
      ],
      12,
      '#3a82c4',
    )
    drawTrace(
      [
        [-2.1, 0.8],
        [-1.3, 1.6],
        [0.4, 1.6],
        [0.4, 2.7],
      ],
      12,
      '#3a82c4',
    )

    // 2. I2C Bus (SDA IO21 & SCL IO22 parallel pair with 45° miters)
    for (const [offset, col] of [
      [-0.14, '#3d85c6'],
      [0.14, '#3474b0'],
    ] as const) {
      drawTrace(
        [
          [-1.5 + offset, -0.5],
          [-1.5 + offset, -1.75 + offset],
          [-0.8 + offset, -2.45 + offset],
          [-0.8 + offset, -2.9],
        ],
        6,
        col,
      )
      drawTrace(
        [
          [-1.5 + offset, -1.75 + offset],
          [-3.7 + offset, -1.75 + offset],
          [-4.4 + offset, -2.45 + offset],
        ],
        6,
        col,
      )
      drawTrace(
        [
          [-2.8 + offset, 0.2 + offset],
          [-3.6 + offset, 0.2 + offset],
          [-4.3 + offset, 0.5 + offset],
        ],
        6,
        col,
      )
      drawTrace(
        [
          [-3.6 + offset, 0.2 + offset],
          [-3.6 + offset, 2.1 + offset],
          [-4.3 + offset, 2.55 + offset],
        ],
        6,
        col,
      )
    }

    // 3. 8-track Keypad Bus (ESP32 IO13..IO23 -> SW1 Keypad 4x4)
    for (let i = 0; i < 8; i++) {
      const z0 = -0.55 + i * 0.18
      const xBend = 1.15 + i * 0.14
      const z1 = -1.75 + (i - 3.5) * 0.16
      drawTrace(
        [
          [0.0, z0],
          [xBend, z0],
          [xBend + 0.55, z1],
          [2.7, z1],
        ],
        5,
        i < 4 ? '#3c80be' : '#4a90d2',
      )
      drawVia(xBend, z0, 7)
    }

    // 4. Relay GPIO18 control trace (U1 -> K1) + NO switched load bus (K1 -> D1 & D2 LEDs)
    drawTrace(
      [
        [-0.3, 0.8],
        [0.1, 1.2],
        [0.1, 2.55],
        [0.5, 2.75],
      ],
      8,
      '#4ea1f0',
    )
    drawTrace(
      [
        [1.55, 2.75],
        [2.55, 2.75],
        [2.95, 1.85],
        [3.65, 1.85],
      ],
      11,
      '#d9a941',
    )
    drawTrace(
      [
        [2.55, 2.75],
        [2.95, 3.25],
        [3.65, 3.25],
      ],
      11,
      '#d9a941',
    )

    // Gold vias at key junctions
    for (const [vx, vz] of [
      [-4.6, -3.7],
      [-2.7, -3.7],
      [-1.5, -1.75],
      [-3.6, 0.2],
      [0.1, 1.2],
      [2.55, 2.75],
      [-5.2, 0.5],
      [-5.2, 2.55],
      [4.9, 1.85],
      [4.9, 3.25],
    ]) {
      drawVia(vx, vz, 10)
    }

    // Component courtyards + silkscreen labels
    drawCourtyard(-1.5, 0.15, 3.3, 2.5, 'U1 · VIETDUINO ESP32', 'IO21/22 I2C · IO18 RELAY')
    drawCourtyard(-0.8, -2.95, 4.7, 1.65, 'U2 · LCD2004 I2C', 'ADDR 0x27 · 5V')
    drawCourtyard(-4.65, -2.55, 1.7, 1.45, 'U3 · RTC', '0x68 · CR2032')
    drawCourtyard(-4.7, 0.5, 1.5, 1.15, 'U4 · BH1750 #1', '0x23 (ADD=GND)')
    drawCourtyard(-4.7, 2.55, 1.5, 1.15, 'U5 · BH1750 #2', '0x5C (ADD=3V3)')
    drawCourtyard(3.85, -1.75, 2.7, 2.8, 'SW1 · KEYPAD 4×4', 'IO13,14,27,26 / 25,33,32,23')
    drawCourtyard(0.75, 2.75, 2.1, 1.55, 'K1 · RELAY 5V', 'GPIO18 · COM/NO')
    drawCourtyard(3.85, 1.85, 1.7, 1.0, 'D1 · LED 5V #1', 'SYNC NO')
    drawCourtyard(3.85, 3.25, 1.7, 1.0, 'D2 · LED 5V #2', 'SYNC NO')

    // Board silkscreen title block bottom-left
    ctx.fillStyle = '#f8fafc'
    ctx.font = 'bold 26px monospace'
    ctx.fillText('PDUAV-ESP32-IOT CARRIER PCB · REV 2.0', 55, h - 42)
    ctx.fillStyle = '#d4a843'
    ctx.font = 'bold 20px monospace'
    ctx.fillText('2-LAYER FR4 · ENIG GOLD · 126×88mm', w - 470, h - 42)
  })

  const pcbMesh = createBoardMesh(bw, bd, bh, '#0f2744', topTex)
  pcbMesh.position.y = bh / 2
  g.add(pcbMesh)

  // 4 Gold ENIG M3 corner mounting holes
  const ringGeo = new THREE.RingGeometry(0.16, 0.28, 24)
  const ringMat = new THREE.MeshStandardMaterial({
    color: '#d9a941',
    metalness: 0.88,
    roughness: 0.22,
    side: THREE.DoubleSide,
  })
  const holeGeo = new THREE.CylinderGeometry(0.15, 0.15, bh + 0.02, 20)
  const holeMat = new THREE.MeshStandardMaterial({ color: '#09111c', roughness: 0.9 })
  for (const [mx, mz] of [
    [-bw / 2 + 0.42, -bd / 2 + 0.42],
    [bw / 2 - 0.42, -bd / 2 + 0.42],
    [-bw / 2 + 0.42, bd / 2 - 0.42],
    [bw / 2 - 0.42, bd / 2 - 0.42],
  ]) {
    const ring = new THREE.Mesh(ringGeo, ringMat)
    ring.rotation.x = -Math.PI / 2
    ring.position.set(mx, bh + 0.004, mz)
    g.add(ring)
    const hole = new THREE.Mesh(holeGeo, holeMat)
    hole.position.set(mx, bh / 2, mz)
    g.add(hole)
  }

  // 3D Gold-capped SMD decoupling capacitors (Altium visual signature!)
  const capBodyGeo = new THREE.BoxGeometry(0.18, 0.09, 0.11)
  const capBodyMat = new THREE.MeshStandardMaterial({ color: '#b47b34', roughness: 0.45 })
  const capEndGeo = new THREE.BoxGeometry(0.04, 0.095, 0.115)
  const capEndMat = new THREE.MeshStandardMaterial({ color: '#e2c16b', metalness: 0.85, roughness: 0.22 })
  for (const [cx, cz] of [
    [-3.45, -3.55],
    [-3.15, -3.55],
    [-3.45, -2.55],
    [-2.4, -1.4],
    [-2.1, -1.4],
    [-0.1, 1.5],
    [0.2, 1.5],
    [2.35, 2.25],
    [2.35, 3.25],
    [1.65, -2.4],
    [1.65, -2.1],
  ]) {
    const body = new THREE.Mesh(capBodyGeo, capBodyMat)
    body.position.set(cx, bh + 0.045, cz)
    g.add(body)
    for (const s of [-0.08, 0.08]) {
      const end = new THREE.Mesh(capEndGeo, capEndMat)
      end.position.set(cx + s, bh + 0.047, cz)
      g.add(end)
    }
  }

  // 3D Green 2-pin 5V DC Screw Power Terminal (J1) at top-left
  const term = new THREE.Mesh(
    new THREE.BoxGeometry(0.75, 0.42, 0.48),
    new THREE.MeshStandardMaterial({ color: '#15803d', roughness: 0.45 }),
  )
  term.position.set(-5.55, bh + 0.21, -3.75)
  g.add(term)
  for (const sx of [-0.18, 0.18]) {
    const screw = new THREE.Mesh(
      new THREE.CylinderGeometry(0.1, 0.1, 0.06, 12),
      new THREE.MeshStandardMaterial({ color: '#cbd5e1', metalness: 0.85, roughness: 0.22 }),
    )
    screw.position.set(-5.55 + sx, bh + 0.44, -3.75)
    g.add(screw)
  }

  // 3D Female Pin Socket Headers on Carrier PCB under modules
  const sockMat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.55 })
  for (const [sx, sz, sw, sd] of [
    [-1.5, -0.82, 2.6, 0.16],
    [-1.5, 1.12, 2.6, 0.16],
    [-4.65, -1.9, 0.85, 0.16],
    [-4.7, 0.0, 0.95, 0.16],
    [-4.7, 2.05, 0.95, 0.16],
    [2.75, -1.75, 0.16, 1.6],
  ]) {
    const sock = new THREE.Mesh(new THREE.BoxGeometry(sw, 0.14, sd), sockMat)
    sock.position.set(sx, bh + 0.07, sz)
    g.add(sock)
  }

  return g
}

export function buildSceneObjects(
  scene: THREE.Scene,
  mode: View3DMode,
  componentTarget: ComponentTarget,
  _profile: HardwareProfile,
  onTextureReady?: () => void,
): DynamicRefs {
  const refs: DynamicRefs = { peripherals: [] }
  const root = new THREE.Group()
  scene.add(root)

  if (mode === 'component') {
    const photoSpecs: Partial<
      Record<
        ComponentTarget,
        { front: string; back?: string; w: number; d: number; h: number; edge: string }
      >
    > = {
      vietduino_esp32: {
        front: assetUrl('hardware/esp32/real-front.jpg'),
        back: assetUrl('hardware/esp32/real-back.jpg'),
        w: 4.2,
        d: 3.1,
        h: 0.16,
        edge: '#14532d',
      },
      mke_b03: {
        front: assetUrl('hardware/mke-b03/real-front.jpg'),
        back: assetUrl('hardware/mke-b03/real-back.jpg'),
        w: 4.2,
        d: 3.1,
        h: 0.16,
        edge: '#0f172a',
      },
      bh1750: {
        front: assetUrl('hardware/bh1750/real-front.jpg'),
        back: assetUrl('hardware/bh1750/real-back.jpg'),
        w: 2.6,
        d: 2.0,
        h: 0.14,
        edge: '#1e3a8a',
      },
      mke_m09: {
        front: assetUrl('hardware/mke-m09/real-front.jpg'),
        back: assetUrl('hardware/mke-m09/real-back.jpg'),
        w: 2.8,
        d: 2.3,
        h: 0.14,
        edge: '#0f172a',
      },
      lcd2004: {
        front: assetUrl('hardware/lcd2004/real-front.jpg'),
        back: assetUrl('hardware/lcd2004/real-back.jpg'),
        w: 5.2,
        d: 3.1,
        h: 0.24,
        edge: '#14532d',
      },
      keypad4x4: {
        front: assetUrl('hardware/keypad4x4/real-front.jpg'),
        back: assetUrl('hardware/keypad4x4/real-back.jpg'),
        w: 3.4,
        d: 3.6,
        h: 0.16,
        edge: '#1f2937',
      },
      mke_m01: {
        front: assetUrl('hardware/mke-m01/real-front.jpg'),
        back: assetUrl('hardware/mke-m01/real-back.jpg'),
        w: 2.8,
        d: 2.0,
        h: 0.14,
        edge: '#0f172a',
      },
      mke_m05: {
        front: assetUrl('hardware/mke-m05/real-front.jpg'),
        back: assetUrl('hardware/mke-m05/real-back.jpg'),
        w: 3.2,
        d: 2.2,
        h: 0.16,
        edge: '#1e3a8a',
      },
    }

    const spec = photoSpecs[componentTarget]
    if (spec) {
      root.add(
        buildPhotoExtrudedBoard(
          spec.front,
          spec.back,
          spec.w,
          spec.d,
          spec.h,
          spec.edge,
          onTextureReady,
        ),
      )
      return refs
    }

    if (componentTarget === 'stack_esp32_b03') {
      const esp = buildVietduinoEsp32()
      const b03 = buildMkeB03Shield()
      b03.position.y = 0.84
      root.add(esp, b03)
      refs.esp32Group = esp
      refs.b03Group = b03
    } else {
      root.add(buildVietduinoEsp32())
    }
    return refs
  }

  // Unified Altium-style 3D Carrier PCB with all 9 real modules mounted cleanly (ZERO flying wires!)
  const carrierPcb = buildAltiumCarrierPcb()
  root.add(carrierPcb)

  const addModuleOnPcb = (
    group: THREE.Group,
    pos: [number, number, number],
    explodeVec: [number, number, number],
  ) => {
    const basePos = new THREE.Vector3(...pos)
    group.position.copy(basePos)
    root.add(group)
    refs.peripherals.push({
      group,
      basePos,
      explodeOffset: new THREE.Vector3(...explodeVec),
    })
  }

  // U1: Vietduino ESP32 mounted on carrier header sockets
  const esp = buildVietduinoEsp32()
  esp.scale.setScalar(0.84)
  addModuleOnPcb(esp, [-1.5, 0.24, 0.15], [0, 1.35, 0])
  refs.esp32Group = esp

  // U2: LCD2004 I2C (0x27)
  const lcd = buildLcd2004(refs)
  lcd.scale.setScalar(0.92)
  addModuleOnPcb(lcd, [-0.8, 0.22, -2.95], [0, 1.55, -0.45])

  // U3: RTC DS1307 (0x68)
  const rtc = buildMkeM09Rtc()
  rtc.scale.setScalar(0.82)
  addModuleOnPcb(rtc, [-4.65, 0.22, -2.55], [-0.45, 1.25, -0.35])

  // U4 & U5: 2× BH1750 (0x23 & 0x5C)
  const bh1 = buildBh1750()
  bh1.scale.setScalar(0.95)
  addModuleOnPcb(bh1, [-4.7, 0.22, 0.5], [-0.5, 1.15, 0])

  const bh2 = buildBh1750()
  bh2.scale.setScalar(0.95)
  addModuleOnPcb(bh2, [-4.7, 0.22, 2.55], [-0.5, 1.15, 0.3])

  // SW1: Keypad 4×4
  const kp = buildKeypad4x4()
  kp.scale.setScalar(0.88)
  addModuleOnPcb(kp, [3.85, 0.22, -1.75], [0.55, 1.35, -0.35])

  // K1: 1× Module Relay 5V (GPIO18)
  const relay = buildMkeM05Relay(refs, 1)
  relay.scale.setScalar(0.86)
  addModuleOnPcb(relay, [0.75, 0.22, 2.75], [0, 1.2, 0.4])

  // D1 & D2: 2× Module LED 5V (Synchronized via Relay NO)
  const led1 = buildMkeM01Led(refs, 1)
  led1.scale.setScalar(0.78)
  addModuleOnPcb(led1, [3.85, 0.22, 1.85], [0.5, 1.15, 0.15])

  const led2 = buildMkeM01Led(refs, 2)
  led2.scale.setScalar(0.78)
  addModuleOnPcb(led2, [3.85, 0.22, 3.25], [0.5, 1.15, 0.45])

  return refs
}

export function disposeSceneResources(scene: THREE.Scene) {
  scene.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose()
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
      for (const m of mats) {
        if (m) {
          const std = m as THREE.MeshStandardMaterial
          if (std.map) std.map.dispose()
          m.dispose()
        }
      }
    }
  })
}
