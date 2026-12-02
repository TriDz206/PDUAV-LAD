import { useCallback, useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { AlertTriangle, Camera, ImageOff, RotateCcw } from 'lucide-react'
import { getLcd2004Lines } from '../engine/simulation'
import {
  buildSceneObjects,
  disposeSceneResources,
  type ComponentTarget,
  type DynamicRefs,
  type View3DMode,
} from '../engine/threeModels'
import type { SimulationState } from '../types/lab'

interface ThreeDViewProps {
  sim: SimulationState
}

type CameraPreset = 'iso' | 'top' | 'front' | 'back' | 'side'

const REFERENCE_IMAGES: Record<
  ComponentTarget,
  { title: string; front?: string; back?: string; assembly?: string; note: string }
> = {
  stack_esp32_b03: {
    title: 'Cụm Vietduino ESP32 + MKE-B03',
    front: '/hardware/mke-b03/real-assembly-esp32.jpg',
    back: '/hardware/esp32/real-back.jpg',
    assembly: '/hardware/mke-b03/render-both.jpg',
    note: 'Cụm lắp ráp chồng 2 tầng chuẩn Arduino form factor, JP1 cắm 5V.',
  },
  vietduino_esp32: {
    title: 'Vietduino ESP32 (ESP-WROOM-32E)',
    front: '/hardware/esp32/real-front.jpg',
    back: '/hardware/esp32/real-back.jpg',
    assembly: '/hardware/esp32/render-both.jpg',
    note: 'IO mức 3.3V, SDA=IO21, SCL=IO22, A0=IO35, A1=IO34.',
  },
  mke_b03: {
    title: 'MKE-B03 Vietduino IO Shield',
    front: '/hardware/mke-b03/real-front.jpg',
    back: '/hardware/mke-b03/real-back.jpg',
    assembly: '/hardware/mke-b03/render-both.jpg',
    note: 'Cột ES: A0=35, A1=34, D2=16, D3=17, 5× I2C, jumper JP1.',
  },
  bh1750: {
    title: 'Cảm biến BH1750 (GY-302)',
    front: '/hardware/bh1750/real-front.jpg',
    back: '/hardware/bh1750/real-back.jpg',
    note: 'I2C 0x23 (ADDR=GND) / 0x5C (ADDR=3V3). Chưa có ảnh góc nghiêng.',
  },
  mke_s02: {
    title: 'Cảm biến quang trở MKE-S02',
    note: 'Chưa có ảnh thật trong thư mục; hiển thị mô hình tham chiếu kỹ thuật.',
  },
  mke_m09: {
    title: 'RTC DS1307 MKE-M09',
    front: '/hardware/mke-m09/real-front.jpg',
    back: '/hardware/mke-m09/real-back.jpg',
    assembly: '/hardware/mke-m09/render-angle.jpg',
    note: 'Pin CR2032 mặt sau, I2C 0x68, nguồn 5VDC.',
  },
  lcd2004: {
    title: 'LCD 2004A + I2C PCF8574T',
    front: '/hardware/lcd2004/real-front.jpg',
    back: '/hardware/lcd2004/real-back.jpg',
    assembly: '/hardware/lcd2004-i2c/real-front.jpg',
    note: 'Màn 2004A-V3.0 ghép module PCF8574T (0x27/0x3F).',
  },
  keypad4x4: {
    title: 'Keypad 4×4 Phím Cứng',
    front: '/hardware/keypad4x4/real-front.jpg',
    back: '/hardware/keypad4x4/real-back.jpg',
    assembly: '/hardware/keypad4x4/pinout.jpg',
    note: 'Thứ tự 8 chân từ trái sang phải: R1..R4, C1..C4.',
  },
  mke_m01: {
    title: 'LED MKE-M01 (10mm)',
    front: '/hardware/mke-m01/real-front.jpg',
    back: '/hardware/mke-m01/real-back.jpg',
    assembly: '/hardware/mke-m01/render-angle.jpg',
    note: 'LED 5VDC điều khiển mức TTL 3.3V/5V (S, +, -).',
  },
  mke_m05: {
    title: 'Relay MKE-M05 (10A 250VAC)',
    front: '/hardware/mke-m05/real-front.jpg',
    back: '/hardware/mke-m05/real-back.jpg',
    assembly: '/hardware/mke-m05/render-front.jpg',
    note: 'Relay Songle SRD-05VDC-SL-C, domino NC / COM / NO.',
  },
}

export function ThreeDView({ sim }: ThreeDViewProps) {
  const mountRef = useRef<HTMLDivElement | null>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const gridRef = useRef<THREE.Object3D | null>(null)
  const baseRef = useRef<THREE.Object3D | null>(null)
  const dynamicRefs = useRef<DynamicRefs>({ peripherals: [] })
  const dirtyRef = useRef(true)

  const orbitRef = useRef({
    theta: 0.72,
    phi: 0.95,
    radius: 13.5,
    targetX: 0,
    targetY: 0.5,
    targetZ: 0,
    dragging: false,
    panning: false,
    lastX: 0,
    lastY: 0,
  })

  const [mode, setMode] = useState<View3DMode>('assembly')
  const [componentTarget, setComponentTarget] = useState<ComponentTarget>('stack_esp32_b03')
  const [explodeFactor, setExplodeFactor] = useState(0.55)
  const [preset, setPreset] = useState<CameraPreset>('iso')
  const [refAngle, setRefAngle] = useState<'front' | 'back' | 'assembly'>('front')

  const markDirty = useCallback(() => {
    dirtyRef.current = true
  }, [])

  const applyPreset = useCallback(
    (p: CameraPreset, currentMode = mode) => {
      setPreset(p)
      const o = orbitRef.current
      const baseR = currentMode === 'component' ? 7.2 : 13.5
      if (p === 'iso') {
        o.theta = 0.72
        o.phi = 0.95
        o.radius = baseR
      } else if (p === 'top') {
        o.theta = 0
        o.phi = 0.06
        o.radius = baseR + 0.5
      } else if (p === 'front') {
        o.theta = 0
        o.phi = 1.48
        o.radius = baseR
      } else if (p === 'back') {
        o.theta = Math.PI
        o.phi = 1.48
        o.radius = baseR
      } else if (p === 'side') {
        o.theta = Math.PI / 2
        o.phi = 1.35
        o.radius = baseR
      }
      o.targetX = 0
      o.targetY = 0.5
      o.targetZ = 0
      markDirty()
    },
    [mode, markDirty],
  )

  // 1. Initialize persistent WebGLRenderer ONCE
  useEffect(() => {
    const container = mountRef.current
    if (!container) return

    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    } catch (err) {
      container.innerHTML = `<div class="missing-photo-box">${err instanceof Error ? err.message : 'Không thể khởi tạo WebGL context.'}</div>`
      return
    }

    const w = Math.max(320, container.clientWidth)
    const h = Math.max(280, container.clientHeight)
    renderer.setSize(w, h)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    container.innerHTML = ''
    container.appendChild(renderer.domElement)
    rendererRef.current = renderer

    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#0b121c')
    sceneRef.current = scene

    const camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 200)
    cameraRef.current = camera

    const ambient = new THREE.AmbientLight('#ffffff', 0.9)
    scene.add(ambient)
    const dir1 = new THREE.DirectionalLight('#ffffff', 1.2)
    dir1.position.set(8, 14, 10)
    scene.add(dir1)
    const dir2 = new THREE.DirectionalLight('#93c5fd', 0.45)
    dir2.position.set(-8, -6, -6)
    scene.add(dir2)

    const grid = new THREE.GridHelper(22, 22, '#274059', '#162436')
    grid.position.y = -0.35
    scene.add(grid)
    gridRef.current = grid

    const studioBase = new THREE.Mesh(
      new THREE.BoxGeometry(14, 0.24, 10),
      new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.7 }),
    )
    studioBase.position.y = -0.45
    studioBase.visible = false
    scene.add(studioBase)
    baseRef.current = studioBase

    const onWheelNative = (e: WheelEvent) => {
      e.preventDefault()
      orbitRef.current.radius = Math.min(28, Math.max(4.2, orbitRef.current.radius + e.deltaY * 0.01))
      markDirty()
    }
    container.addEventListener('wheel', onWheelNative, { passive: false })

    const ro = new ResizeObserver(() => {
      if (!container || !rendererRef.current || !cameraRef.current) return
      const nw = Math.max(320, container.clientWidth)
      const nh = Math.max(280, container.clientHeight)
      cameraRef.current.aspect = nw / nh
      cameraRef.current.updateProjectionMatrix()
      rendererRef.current.setSize(nw, nh)
      markDirty()
    })
    ro.observe(container)

    let rafId = 0
    const tick = () => {
      if (dirtyRef.current && rendererRef.current && sceneRef.current && cameraRef.current) {
        const o = orbitRef.current
        const sinPhi = Math.sin(o.phi)
        cameraRef.current.position.set(
          o.targetX + o.radius * sinPhi * Math.sin(o.theta),
          o.targetY + o.radius * Math.cos(o.phi),
          o.targetZ + o.radius * sinPhi * Math.cos(o.theta),
        )
        cameraRef.current.lookAt(o.targetX, o.targetY, o.targetZ)
        rendererRef.current.render(sceneRef.current, cameraRef.current)
        dirtyRef.current = false
      }
      rafId = requestAnimationFrame(tick)
    }
    tick()

    return () => {
      cancelAnimationFrame(rafId)
      ro.disconnect()
      container.removeEventListener('wheel', onWheelNative)
      disposeSceneResources(scene)
      renderer.dispose()
      rendererRef.current = null
      sceneRef.current = null
      cameraRef.current = null
    }
  }, [markDirty])

  // 2. Rebuild ONLY the model group when mode, componentTarget, or hardwareProfile changes
  useEffect(() => {
    const scene = sceneRef.current
    if (!scene) return

    // Remove previous model groups (keep lights, grid, studioBase)
    const toRemove: THREE.Object3D[] = []
    for (const child of scene.children) {
      if (child instanceof THREE.Group) {
        toRemove.push(child)
      }
    }
    for (const obj of toRemove) {
      scene.remove(obj)
      obj.traverse((n) => {
        if (n instanceof THREE.Mesh) {
          n.geometry.dispose()
          const mats = Array.isArray(n.material) ? n.material : [n.material]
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

    scene.background = new THREE.Color(
      mode === 'render' ? '#161f2c' : mode === 'pcb' ? '#070c14' : '#0b121c',
    )
    if (gridRef.current) gridRef.current.visible = mode !== 'render'
    if (baseRef.current) baseRef.current.visible = mode === 'render'

    dynamicRefs.current = buildSceneObjects(scene, mode, componentTarget, sim.hardwareProfile)
    markDirty()
  }, [mode, componentTarget, sim.hardwareProfile, markDirty])

  // 3. Apply Exploded View offsets in-place (no WebGL rebuild)
  useEffect(() => {
    const refs = dynamicRefs.current
    const factor = mode === 'exploded' ? explodeFactor : 0
    if (refs.b03Group) {
      refs.b03Group.position.y = 0.84 + factor * 1.6
    }
    if (refs.wiresGroup) {
      refs.wiresGroup.visible = factor < 0.25
    }
    for (const p of refs.peripherals) {
      p.group.position.copy(p.basePos).addScaledVector(p.explodeOffset, factor)
    }
    markDirty()
  }, [mode, explodeFactor, markDirty])

  // 4. Update LED/Relay emissive & LCD2004 canvas texture in-place on simulation ticks
  useEffect(() => {
    const refs = dynamicRefs.current
    const z1On = sim.lamps.some((l) => l.zone === 1 && l.isOn)
    const z2On = sim.lamps.some((l) => l.zone === 2 && l.isOn)

    if (refs.led1Mat) {
      refs.led1Mat.color.set(z1On ? '#fde047' : '#a16207')
      refs.led1Mat.emissiveIntensity = z1On ? 0.85 : 0
    }
    if (refs.led2Mat) {
      refs.led2Mat.color.set(z2On ? '#fde047' : '#a16207')
      refs.led2Mat.emissiveIntensity = z2On ? 0.85 : 0
    }
    if (refs.relay1IndMat) refs.relay1IndMat.emissiveIntensity = z1On ? 1.0 : 0
    if (refs.relay2IndMat) refs.relay2IndMat.emissiveIntensity = z2On ? 1.0 : 0

    if (refs.lcdCanvas && refs.lcdTex) {
      const ctx = refs.lcdCanvas.getContext('2d')
      if (ctx) {
        ctx.fillStyle = '#7ba428'
        ctx.fillRect(0, 0, refs.lcdCanvas.width, refs.lcdCanvas.height)
        ctx.fillStyle = '#142606'
        ctx.font = 'bold 28px monospace'
        const lines = getLcd2004Lines(sim)
        lines.forEach((line, i) => {
          ctx.fillText(line, 18, 42 + i * 42)
        })
        refs.lcdTex.needsUpdate = true
      }
    }
    markDirty()
  }, [sim, mode, componentTarget, markDirty])

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    orbitRef.current.dragging = true
    orbitRef.current.panning = e.button === 2 || e.shiftKey
    orbitRef.current.lastX = e.clientX
    orbitRef.current.lastY = e.clientY
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const o = orbitRef.current
    if (!o.dragging) return
    const dx = e.clientX - o.lastX
    const dy = e.clientY - o.lastY
    o.lastX = e.clientX
    o.lastY = e.clientY
    if (o.panning) {
      o.targetX -= dx * 0.014
      o.targetZ -= dy * 0.014
    } else {
      o.theta -= dx * 0.01
      o.phi = Math.min(3.0, Math.max(0.06, o.phi - dy * 0.01))
    }
    markDirty()
  }

  const handlePointerUp = () => {
    orbitRef.current.dragging = false
  }

  const handleSnapshot = () => {
    if (!rendererRef.current || !sceneRef.current || !cameraRef.current) return
    rendererRef.current.render(sceneRef.current, cameraRef.current)
    const a = document.createElement('a')
    a.href = rendererRef.current.domElement.toDataURL('image/png')
    a.download = `pduav-3d-${mode}.png`
    a.click()
  }

  const activeRef = REFERENCE_IMAGES[componentTarget]
  const refUrl =
    refAngle === 'front'
      ? activeRef.front
      : refAngle === 'back'
        ? activeRef.back
        : activeRef.assembly

  return (
    <div className="workspace-scroll">
      <div className="view-header-bar">
        <div>
          <div className="title-with-badge">
            <h2>Thiết Kế & Trực Quan Hóa 3D (WebGL)</h2>
            <span className="warn-badge">REFERENCE-BASED MODEL · NOT VERIFIED CAD</span>
          </div>
          <p className="view-subtitle">
            Kéo chuột trái để xoay · Shift + kéo (hoặc chuột phải) để di chuyển · Cuộn chuột để Zoom · Cập nhật trạng thái LED/Relay/LCD trực tiếp theo mô phỏng.
          </p>
        </div>

        <div className="control-cluster">
          <button className="btn-secondary" onClick={handleSnapshot}>
            <Camera size={14} /> Chụp ảnh 3D
          </button>
          <button className="btn-secondary" onClick={() => applyPreset('iso')}>
            <RotateCcw size={14} /> Reset góc nhìn
          </button>
        </div>
      </div>

      <div className="warning-banner">
        <AlertTriangle size={15} />
        <span>
          <strong>REFERENCE-BASED MODEL / NOT VERIFIED CAD:</strong> Mô hình 3D dựng trực quan theo cụm Vietduino ESP32 + MKE-B03 và các module tham chiếu từ ảnh thực tế; không dùng thay thế bản vẽ CAD kích thước chế tạo.
        </span>
      </div>

      <div className="three-toolbar eng-panel">
        <div className="segmented-control">
          {(
            [
              { id: 'assembly', label: 'Assembly View' },
              { id: 'component', label: 'Component 3D' },
              { id: 'pcb', label: 'PCB Visualization' },
              { id: 'render', label: 'Product Rendering' },
              { id: 'exploded', label: 'Exploded View' },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              className={mode === m.id ? 'active' : ''}
              onClick={() => {
                setMode(m.id)
                applyPreset(preset, m.id)
              }}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div className="segmented-control">
          {(
            [
              { id: 'iso', label: 'Góc nghiêng' },
              { id: 'top', label: 'Trên xuống' },
              { id: 'front', label: 'Mặt trước' },
              { id: 'back', label: 'Mặt sau' },
              { id: 'side', label: 'Cạnh bên' },
            ] as const
          ).map((p) => (
            <button key={p.id} className={preset === p.id ? 'active' : ''} onClick={() => applyPreset(p.id)}>
              {p.label}
            </button>
          ))}
        </div>

        <select
          aria-label="Chọn linh kiện tham chiếu"
          value={componentTarget}
          onChange={(e) => setComponentTarget(e.target.value as ComponentTarget)}
        >
          <option value="stack_esp32_b03">Cụm Vietduino ESP32 + MKE-B03</option>
          <option value="vietduino_esp32">Vietduino ESP32</option>
          <option value="mke_b03">MKE-B03 IO Shield</option>
          <option value="bh1750">Cảm biến BH1750 (GY-302)</option>
          <option value="mke_s02">Cảm biến LDR MKE-S02</option>
          <option value="mke_m09">RTC DS1307 MKE-M09</option>
          <option value="lcd2004">LCD 2004A + I2C</option>
          <option value="keypad4x4">Keypad 4×4</option>
          <option value="mke_m01">LED MKE-M01</option>
          <option value="mke_m05">Relay MKE-M05</option>
        </select>

        {mode === 'exploded' && (
          <label className="inline-slider">
            Độ tách lớp: <strong>{Math.round(explodeFactor * 100)}%</strong>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={explodeFactor}
              onChange={(e) => setExplodeFactor(Number(e.target.value))}
            />
          </label>
        )}
      </div>

      <div className="three-workspace-split">
        <div
          ref={mountRef}
          className="three-viewport eng-panel"
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        />

        {/* Real Reference Photo Verification Sidecard */}
        <aside className="eng-panel three-ref-card">
          <h4>Ảnh Tham Chiếu Thực Tế</h4>
          <strong className="ref-title">{activeRef.title}</strong>
          <div className="photo-tab-bar">
            <button className={refAngle === 'front' ? 'active' : ''} onClick={() => setRefAngle('front')}>
              Mặt trước
            </button>
            <button className={refAngle === 'back' ? 'active' : ''} onClick={() => setRefAngle('back')}>
              Mặt sau
            </button>
            <button className={refAngle === 'assembly' ? 'active' : ''} onClick={() => setRefAngle('assembly')}>
              Lắp ráp / Render
            </button>
          </div>
          <div className="ref-photo-box">
            {refUrl ? (
              <img src={refUrl} alt={activeRef.title} />
            ) : (
              <div className="missing-photo-box">
                <ImageOff size={22} />
                <span>Chưa có ảnh cho góc nhìn này</span>
              </div>
            )}
          </div>
          <p className="muted-sub">{activeRef.note}</p>
        </aside>
      </div>
    </div>
  )
}
