import * as THREE from 'three'
import type { HardwareProfile } from '../types/lab'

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

export function buildSceneObjects(
  scene: THREE.Scene,
  mode: View3DMode,
  componentTarget: ComponentTarget,
  profile: HardwareProfile,
): DynamicRefs {
  const refs: DynamicRefs = { peripherals: [] }
  const root = new THREE.Group()
  scene.add(root)

  if (mode === 'component') {
    if (componentTarget === 'stack_esp32_b03') {
      const esp = buildVietduinoEsp32()
      const b03 = buildMkeB03Shield()
      b03.position.y = 0.84
      root.add(esp, b03)
      refs.esp32Group = esp
      refs.b03Group = b03
    } else if (componentTarget === 'vietduino_esp32') {
      root.add(buildVietduinoEsp32())
    } else if (componentTarget === 'mke_b03') {
      root.add(buildMkeB03Shield())
    } else if (componentTarget === 'bh1750') {
      root.add(buildBh1750())
    } else if (componentTarget === 'mke_s02') {
      root.add(buildMkeS02())
    } else if (componentTarget === 'mke_m09') {
      root.add(buildMkeM09Rtc())
    } else if (componentTarget === 'lcd2004') {
      root.add(buildLcd2004(refs))
    } else if (componentTarget === 'keypad4x4') {
      root.add(buildKeypad4x4())
    } else if (componentTarget === 'mke_m01') {
      root.add(buildMkeM01Led(refs, 1))
    } else if (componentTarget === 'mke_m05') {
      root.add(buildMkeM05Relay(refs, 1))
    }
    return refs
  }

  // Full System Assembly
  const esp = buildVietduinoEsp32()
  const b03 = buildMkeB03Shield()
  b03.position.y = 0.84
  root.add(esp, b03)
  refs.esp32Group = esp
  refs.b03Group = b03

  const addPeri = (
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

  addPeri(buildMkeM09Rtc(), [-4.1, 0.2, -2.0], [-1.3, 0.35, -0.6])

  if (profile === 'mkes02_led') {
    addPeri(buildMkeS02(), [-4.4, 0.14, 0.4], [-1.4, 0.35, 0.2])
    addPeri(buildMkeS02(), [-4.4, 0.14, 2.2], [-1.4, 0.35, 0.8])
  } else {
    addPeri(buildBh1750(), [-4.4, 0.14, 0.4], [-1.4, 0.35, 0.2])
    addPeri(buildBh1750(), [-4.4, 0.14, 2.1], [-1.4, 0.35, 0.8])
  }

  addPeri(buildLcd2004(refs), [0.1, 0.22, -3.55], [0, 0.6, -1.3])
  addPeri(buildKeypad4x4(), [4.3, 0.14, -1.9], [1.3, 0.35, -0.6])

  if (profile === 'mkes02_led') {
    addPeri(buildMkeM01Led(refs, 1), [4.2, 0.14, 1.1], [1.3, 0.35, 0.3])
    addPeri(buildMkeM01Led(refs, 2), [4.2, 0.14, 3.0], [1.3, 0.35, 0.9])
  } else if (profile === 'hybrid') {
    addPeri(buildMkeM05Relay(refs, 1), [4.2, 0.14, 1.1], [1.3, 0.35, 0.3])
    addPeri(buildMkeM01Led(refs, 2), [4.2, 0.14, 3.1], [1.3, 0.35, 0.9])
  } else {
    addPeri(buildMkeM05Relay(refs, 1), [4.2, 0.14, 1.0], [1.3, 0.35, 0.3])
    addPeri(buildMkeM05Relay(refs, 2), [4.2, 0.14, 3.4], [1.3, 0.35, 0.9])
  }

  // Reference 3D bus wiring
  const wiresGroup = new THREE.Group()
  const wireSpecs: Array<{ from: [number, number, number]; to: [number, number, number]; color: string }> = [
    { from: [-0.4, 0.96, -0.7], to: [-3.4, 0.25, -1.9], color: '#eab308' },
    { from: [-0.4, 0.96, 0.4], to: [-3.8, 0.25, 0.5], color: '#22c55e' },
    { from: [0.0, 0.96, -0.9], to: [0.1, 0.25, -2.4], color: '#ef4444' },
    { from: [0.85, 0.96, 0.4], to: [3.5, 0.25, 1.1], color: '#3b82f6' },
    { from: [0.85, 0.96, -0.5], to: [3.0, 0.25, -1.8], color: '#a855f7' },
  ]
  for (const ws of wireSpecs) {
    const mid: [number, number, number] = [
      (ws.from[0] + ws.to[0]) * 0.5,
      Math.max(ws.from[1], ws.to[1]) + 0.55,
      (ws.from[2] + ws.to[2]) * 0.5,
    ]
    const curve = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(...ws.from),
      new THREE.Vector3(...mid),
      new THREE.Vector3(...ws.to),
    )
    wiresGroup.add(
      new THREE.Mesh(
        new THREE.TubeGeometry(curve, 18, 0.04, 8, false),
        new THREE.MeshStandardMaterial({ color: ws.color }),
      ),
    )
  }
  root.add(wiresGroup)
  refs.wiresGroup = wiresGroup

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
